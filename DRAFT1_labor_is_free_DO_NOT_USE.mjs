// EP38 — The Job Profit Tracker engine. Pure, deterministic, integer cents + integer centi-hours.
// Shared verbatim between the node harness and the giveaway page (ES module).
// Inputs: jobs.csv (job_id, job_name, client, status, quoted_revenue, est_labor_hours,
//   labor_cost_rate, opened, due) and entries.csv (job_id, date, type, description, amount, hours).
// entry types: invoice, payment, labor, material, expense, subcontractor, change_order.

export const DEFAULTS = { targetMarginPct: 15, laborOverrunPct: 10, bannerLossPct: 15, asOf: null };

const DIM = [31,28,31,30,31,30,31,31,30,31,30,31];
function isLeap(y){ return (y%4===0 && y%100!==0) || y%400===0; }
function daysInMonth(y,m){ return m===2 && isLeap(y) ? 29 : DIM[m-1]; }

export function parseDate(s){
  if (typeof s !== "string") return null;
  const t = s.trim(); if (!t) return null;
  let y,m,d, mm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (mm){ y=+mm[1]; m=+mm[2]; d=+mm[3]; }
  else { mm = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t); if (!mm) return null; m=+mm[1]; d=+mm[2]; y=+mm[3]; }
  if (y<2000||y>2100||m<1||m>12||d<1||d>daysInMonth(y,m)) return null;
  return y*10000+m*100+d;
}
export function dateStr(k){
  const y=Math.floor(k/10000), m=Math.floor(k/100)%100, d=k%100;
  return `${y}-${String(m).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
}

export function parseMoney(s){
  if (typeof s !== "string") return null;
  let t = s.trim(); if (t==="") return null;
  let neg=false;
  if (/^\(.*\)$/.test(t)){ neg=true; t=t.slice(1,-1).trim(); }
  if (t.startsWith("-")){ neg=!neg; t=t.slice(1); }
  if (t.startsWith("$")) t=t.slice(1);
  t = t.replace(/,/g,"").trim();
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const cents = parseInt(m[1],10)*100 + (m[2] ? parseInt((m[2]+"0").slice(0,2),10) : 0);
  return neg ? -cents : cents;
}
// hours → integer centi-hours (hundredths). Accepts "12", "12.5", "12.75".
export function parseHours(s){
  if (typeof s !== "string") return null;
  let t = s.trim(); if (t==="") return 0;
  if (t.startsWith("-")) return null;  // negative hours are a data error
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return parseInt(m[1],10)*100 + (m[2] ? parseInt((m[2]+"0").slice(0,2),10) : 0);
}

export function parseCSV(text){
  const rows=[]; let row=[], field="", inQ=false;
  for (let i=0;i<text.length;i++){
    const c=text[i];
    if (inQ){ if (c==='"'){ if (text[i+1]==='"'){ field+='"'; i++; } else inQ=false; } else field+=c; }
    else if (c==='"') inQ=true;
    else if (c===','){ row.push(field); field=""; }
    else if (c==='\n'){ row.push(field.replace(/\r$/,"")); rows.push(row); row=[]; field=""; }
    else field+=c;
  }
  if (field!=="" || row.length){ row.push(field.replace(/\r$/,"")); rows.push(row); }
  return rows.filter(r => !(r.length===1 && r[0].trim()===""));
}
function headerIndex(header, names){
  const idx={}, low = header.map(h=>h.trim().toLowerCase());
  for (const n of names){ const i = low.indexOf(n); if (i<0) return null; idx[n]=i; }
  return idx;
}
const COST_TYPES = new Set(["labor","material","expense","subcontractor"]);
const KNOWN_TYPES = new Set(["invoice","payment","labor","material","expense","subcontractor","change_order"]);

export function audit(jobsText, entriesText, optsIn){
  const opts = Object.assign({}, DEFAULTS, optsIn||{});
  const out = { hygiene: [], flags: [], jobs: [], summary: {}, banner: null };

  // ---- jobs ----
  const jRows = parseCSV(jobsText);
  if (!jRows.length) return { error: "jobs file is empty" };
  const jIdx = headerIndex(jRows[0], ["job_id","job_name","client","status","quoted_revenue","est_labor_hours","labor_cost_rate","opened","due"]);
  if (!jIdx) return { error: "jobs file is missing required columns (job_id, job_name, client, status, quoted_revenue, est_labor_hours, labor_cost_rate, opened, due)" };
  const jobs = new Map(); const dupJobIds = new Set();
  for (let r=1;r<jRows.length;r++){
    const row=jRows[r];
    const id = (row[jIdx["job_id"]]||"").trim();
    const name = (row[jIdx["job_name"]]||"").trim();
    const client = (row[jIdx["client"]]||"").trim();
    const status = (row[jIdx["status"]]||"").trim().toLowerCase();
    const quoted = parseMoney(row[jIdx["quoted_revenue"]]||"");
    const estH = parseHours(row[jIdx["est_labor_hours"]]||"");
    const rate = parseMoney(row[jIdx["labor_cost_rate"]]||"");
    const opened = parseDate(row[jIdx["opened"]]||"");
    const due = parseDate(row[jIdx["due"]]||"");
    if (!id){ out.hygiene.push({file:"jobs",line:r+1,id:"",kind:"MISSING_JOB_ID",detail:name||"(blank)"}); continue; }
    if (jobs.has(id) || dupJobIds.has(id)){ dupJobIds.add(id); out.hygiene.push({file:"jobs",line:r+1,id,kind:"DUPLICATE_JOB",detail:id}); jobs.delete(id); continue; }
    if (status!=="open" && status!=="closed"){ out.hygiene.push({file:"jobs",line:r+1,id,kind:"BAD_STATUS",detail:(row[jIdx["status"]]||"").trim()}); continue; }
    if (quoted===null||estH===null||rate===null){ out.hygiene.push({file:"jobs",line:r+1,id,kind:"INVALID_JOB_FIELD",detail:"quoted_revenue, est_labor_hours or labor_cost_rate would not parse"}); continue; }
    if (due===null && (row[jIdx["due"]]||"").trim()!==""){ out.hygiene.push({file:"jobs",line:r+1,id,kind:"INVALID_DATE",detail:(row[jIdx["due"]]||"").trim()}); continue; }
    jobs.set(id, { id, name, client, status, quoted, estH, rate, opened, due, line:r+1,
      revenue:0, laborCost:0, matExp:0, actualH:0, nEntries:0 });
  }

  // ---- entries ----
  const eRows = parseCSV(entriesText);
  if (!eRows.length) return { error: "entries file is empty" };
  const eIdx = headerIndex(eRows[0], ["job_id","date","type","description","amount","hours"]);
  if (!eIdx) return { error: "entries file is missing required columns (job_id, date, type, description, amount, hours)" };
  let maxDate=null; const seenEntry=new Map();
  for (let r=1;r<eRows.length;r++){
    const row=eRows[r];
    const id = (row[eIdx["job_id"]]||"").trim();
    const dk = parseDate(row[eIdx["date"]]||"");
    const type = (row[eIdx["type"]]||"").trim().toLowerCase();
    const desc = (row[eIdx["description"]]||"").trim();
    const amtRaw = row[eIdx["amount"]]||"";
    const hoursRaw = row[eIdx["hours"]]||"";
    if (dk===null){ out.hygiene.push({file:"entries",line:r+1,id,kind:"INVALID_DATE",detail:(row[eIdx["date"]]||"").trim()}); continue; }
    if (dk>maxDate || maxDate===null) maxDate=dk;
    if (!KNOWN_TYPES.has(type)){ out.hygiene.push({file:"entries",line:r+1,id,kind:"UNKNOWN_TYPE",detail:(row[eIdx["type"]]||"").trim()}); continue; }
    if (!jobs.has(id)){
      out.flags.push({kind:"ORPHAN_ENTRY",id,date:dateStr(dk),amount:0,
        detail:`a ${type||"?"} entry${desc?` ("${desc}")`:""} points at job ${id||"(blank)"}, which is not in the job list`});
      continue;
    }
    const job = jobs.get(id);
    if (type==="labor"){
      const h = parseHours(hoursRaw);
      if (h===null){ out.hygiene.push({file:"entries",line:r+1,id,kind:"INVALID_HOURS",detail:hoursRaw.trim()}); continue; }
      // exact duplicate labor line guard
      const key = id+"|"+dateStr(dk)+"|labor|"+desc+"|"+h;
      const n=(seenEntry.get(key)||0)+1; seenEntry.set(key,n);
      if (n>1){ out.flags.push({kind:"DUPLICATE_ENTRY",id,date:dateStr(dk),amount:0,detail:`duplicate labor line on ${id}: ${(h/100).toFixed(2)} h "${desc}"`}); continue; }
      job.actualH += h;
      /* DRAFT 1 BUG: labor hours are tracked but never costed — labor is treated as free */
      job.nEntries++;
      continue;
    }
    const amt = parseMoney(amtRaw);
    if (amt===null){ out.hygiene.push({file:"entries",line:r+1,id,kind:"INVALID_AMOUNT",detail:amtRaw.trim()}); continue; }
    const key = id+"|"+dateStr(dk)+"|"+type+"|"+desc+"|"+amt;
    const n=(seenEntry.get(key)||0)+1; seenEntry.set(key,n);
    if (n>1){ out.flags.push({kind:"DUPLICATE_ENTRY",id,date:dateStr(dk),amount:amt,detail:`duplicate ${type} line on ${id}: ${(amt/100).toFixed(2)} "${desc}"`}); continue; }
    job.nEntries++;
    if (type==="invoice") job.revenue += amt;
    else if (type==="change_order") job.quoted += amt;     // adjusts the contract, not actual billings
    else if (type==="payment") { /* cash receipt — NOT revenue for P&L */ }
    else if (COST_TYPES.has(type)) job.matExp += amt;       // material/expense/subcontractor
  }

  const asOf = opts.asOf!=null ? parseDate(opts.asOf) : maxDate;

  // ---- per-job math + flags ----
  const jobList = [...jobs.values()].sort((a,b)=> (a.id<b.id?-1:a.id>b.id?1:0));
  for (const j of jobList){
    j.cost = j.laborCost + j.matExp;
    j.profit = j.revenue - j.cost;
    j.marginBp = j.revenue>0 ? Math.round(j.profit*10000/j.revenue) : null;
    j.jobFlags = [];
    if (j.status==="closed"){
      if (j.profit < 0){
        j.jobFlags.push("UNDERWATER");
        out.flags.push({kind:"UNDERWATER_JOB",id:j.id,date:j.due?dateStr(j.due):"",amount:j.profit,
          detail:`${j.name} billed ${(j.revenue/100).toFixed(2)} but cost ${(j.cost/100).toFixed(2)} — lost ${(Math.abs(j.profit)/100).toFixed(2)}`});
      } else if (j.revenue>0 && j.marginBp < opts.targetMarginPct*100){
        j.jobFlags.push("THIN_MARGIN");
        out.flags.push({kind:"THIN_MARGIN",id:j.id,date:j.due?dateStr(j.due):"",amount:j.profit,
          detail:`${j.name} cleared only ${(j.marginBp/100).toFixed(1)}% — under the ${opts.targetMarginPct}% target`});
      }
    } else { // open
      if (asOf!=null && j.due!=null && j.due < asOf){
        j.jobFlags.push("OVERDUE_OPEN");
        out.flags.push({kind:"OVERDUE_OPEN",id:j.id,date:dateStr(j.due),amount:j.cost,
          detail:`${j.name} is still open, past its ${dateStr(j.due)} due date, with ${(j.cost/100).toFixed(2)} already spent`});
      }
    }
    if (j.estH>0 && j.actualH > Math.round(j.estH*(100+opts.laborOverrunPct)/100)){
      j.jobFlags.push("OVER_LABOR");
      out.flags.push({kind:"OVER_LABOR",id:j.id,date:"",amount:Math.round((j.actualH-j.estH)*j.rate/100),
        detail:`${j.name} burned ${(j.actualH/100).toFixed(2)} h against a ${(j.estH/100).toFixed(2)} h estimate`});
    }
    if (j.cost > j.quoted && j.quoted>0){
      j.jobFlags.push("OVER_BUDGET");
    }
  }

  // ---- summary ----
  const S = { jobsTotal: jobList.length, closed:0, open:0,
    revenue:0, cost:0, laborCost:0, matExp:0, profit:0, blendedBp:null,
    underwater:0, underwaterLoss:0, winnersProfit:0, thinMargin:0, overLabor:0, overdueOpen:0,
    openCost:0, orphanEntries: out.flags.filter(f=>f.kind==="ORPHAN_ENTRY").length,
    duplicateEntries: out.flags.filter(f=>f.kind==="DUPLICATE_ENTRY").length,
    hygieneRows: out.hygiene.length };
  let closedRevenue=0;
  for (const j of jobList){
    if (j.status==="closed"){
      S.closed++; S.revenue+=j.revenue; S.cost+=j.cost; S.laborCost+=j.laborCost; S.matExp+=j.matExp; S.profit+=j.profit;
      closedRevenue+=j.revenue;
      if (j.profit<0){ S.underwater++; S.underwaterLoss+=Math.abs(j.profit); }
      else { S.winnersProfit+=j.profit; if (j.marginBp!==null && j.marginBp < opts.targetMarginPct*100) S.thinMargin++; }
    } else { S.open++; S.openCost+=j.cost; }
    if (j.jobFlags.includes("OVER_LABOR")) S.overLabor++;
    if (j.jobFlags.includes("OVERDUE_OPEN")) S.overdueOpen++;
  }
  S.blendedBp = S.revenue>0 ? Math.round(S.profit*10000/S.revenue) : null;
  // the scary ratio: how much of your winners' profit the losers erased
  S.lossShareBp = S.winnersProfit>0 ? Math.round(S.underwaterLoss*10000/S.winnersProfit) : (S.underwaterLoss>0?999999:0);
  if (S.underwater>0 && S.lossShareBp > opts.bannerLossPct*100){
    out.banner = `DON'T BID THE NEXT ONE LIKE THE LAST ONE — ${S.underwater} finished job${S.underwater===1?"":"s"} lost money, erasing ${(S.lossShareBp/100).toFixed(1)}% of the profit your other jobs made.`;
  }
  out.summary = S;

  out.jobs = jobList.map(j=>({ id:j.id, name:j.name, client:j.client, status:j.status,
    quoted:j.quoted, revenue:j.revenue, laborCost:j.laborCost, matExp:j.matExp, cost:j.cost,
    profit:j.profit, marginBp:j.marginBp, estH:j.estH, actualH:j.actualH, due:j.due?dateStr(j.due):null,
    flags:j.jobFlags.slice() }));
  out.flags.sort((a,b)=> a.kind<b.kind?-1:a.kind>b.kind?1: (a.id<b.id?-1:a.id>b.id?1:0));
  out.asOf = asOf!=null ? dateStr(asOf) : null;
  return out;
}
