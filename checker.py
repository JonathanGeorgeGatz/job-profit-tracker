#!/usr/bin/env python3
"""EP38 independent checker — reimplements the Job Profit Tracker spec from scratch.
Usage: checker.py jobs.csv entries.csv [targetMarginPct] [laborOverrunPct] [bannerLossPct] [asOf]
Prints canonical JSON (integer cents, integer centi-hours) for diffing against the JS engine."""
import sys, json, re, math
def rhu(x): return math.floor(x+0.5)  # matches JS Math.round (half toward +Inf)

DIM=[31,28,31,30,31,30,31,31,30,31,30,31]
def leap(y): return (y%4==0 and y%100!=0) or y%400==0
def dim(y,m): return 29 if m==2 and leap(y) else DIM[m-1]
def parse_date(s):
    if not isinstance(s,str): return None
    t=s.strip()
    if not t: return None
    m=re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})",t)
    if m: y,mo,d=int(m.group(1)),int(m.group(2)),int(m.group(3))
    else:
        m=re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})",t)
        if not m: return None
        mo,d,y=int(m.group(1)),int(m.group(2)),int(m.group(3))
    if y<2000 or y>2100 or mo<1 or mo>12 or d<1 or d>dim(y,mo): return None
    return y*10000+mo*100+d
def dstr(k): return "%04d-%02d-%02d"%(k//10000,(k//100)%100,k%100)
def parse_money(s):
    if not isinstance(s,str): return None
    t=s.strip()
    if t=="": return None
    neg=False
    if t.startswith("(") and t.endswith(")"): neg=True; t=t[1:-1].strip()
    if t.startswith("-"): neg=not neg; t=t[1:]
    if t.startswith("$"): t=t[1:]
    t=t.replace(",","").strip()
    m=re.fullmatch(r"(\d+)(?:\.(\d{1,2}))?",t)
    if not m: return None
    cents=int(m.group(1))*100+(int((m.group(2)+"0")[:2]) if m.group(2) else 0)
    return -cents if neg else cents
def parse_hours(s):
    if not isinstance(s,str): return None
    t=s.strip()
    if t=="": return 0
    if t.startswith("-"): return None
    m=re.fullmatch(r"(\d+)(?:\.(\d{1,2}))?",t)
    if not m: return None
    return int(m.group(1))*100+(int((m.group(2)+"0")[:2]) if m.group(2) else 0)
def parse_csv(text):
    rows=[]; row=[]; field=""; inq=False; i=0
    while i<len(text):
        c=text[i]
        if inq:
            if c=='"':
                if i+1<len(text) and text[i+1]=='"': field+='"'; i+=1
                else: inq=False
            else: field+=c
        elif c=='"': inq=True
        elif c==",": row.append(field); field=""
        elif c=="\n": row.append(field[:-1] if field.endswith("\r") else field); rows.append(row); row=[]; field=""
        else: field+=c
        i+=1
    if field!="" or row: row.append(field[:-1] if field.endswith("\r") else field); rows.append(row)
    return [r for r in rows if not (len(r)==1 and r[0].strip()=="")]
def hidx(header,names):
    low=[h.strip().lower() for h in header]; out={}
    for n in names:
        if n not in low: return None
        out[n]=low.index(n)
    return out

COST_TYPES={"labor","material","expense","subcontractor"}
KNOWN_TYPES={"invoice","payment","labor","material","expense","subcontractor","change_order"}

def audit(jtext,etext,target=15,laborover=10,bannerloss=15,asof=None):
    hyg=[]; flags=[]
    jrow=parse_csv(jtext)
    if not jrow: return {"error":"jobs file is empty"}
    ji=hidx(jrow[0],["job_id","job_name","client","status","quoted_revenue","est_labor_hours","labor_cost_rate","opened","due"])
    if ji is None: return {"error":"jobs file is missing required columns (job_id, job_name, client, status, quoted_revenue, est_labor_hours, labor_cost_rate, opened, due)"}
    jobs={}; dup=set()
    for r in range(1,len(jrow)):
        row=jrow[r]
        def c(n): return row[ji[n]] if ji[n]<len(row) else ""
        jid=c("job_id").strip(); name=c("job_name").strip(); client=c("client").strip()
        status=c("status").strip().lower(); quoted=parse_money(c("quoted_revenue"))
        estH=parse_hours(c("est_labor_hours")); rate=parse_money(c("labor_cost_rate"))
        opened=parse_date(c("opened")); due=parse_date(c("due"))
        if not jid: hyg.append({"file":"jobs","line":r+1,"id":"","kind":"MISSING_JOB_ID","detail":name or "(blank)"}); continue
        if jid in jobs or jid in dup:
            dup.add(jid); hyg.append({"file":"jobs","line":r+1,"id":jid,"kind":"DUPLICATE_JOB","detail":jid}); jobs.pop(jid,None); continue
        if status not in ("open","closed"): hyg.append({"file":"jobs","line":r+1,"id":jid,"kind":"BAD_STATUS","detail":c("status").strip()}); continue
        if quoted is None or estH is None or rate is None:
            hyg.append({"file":"jobs","line":r+1,"id":jid,"kind":"INVALID_JOB_FIELD","detail":"quoted_revenue, est_labor_hours or labor_cost_rate would not parse"}); continue
        if due is None and c("due").strip()!="":
            hyg.append({"file":"jobs","line":r+1,"id":jid,"kind":"INVALID_DATE","detail":c("due").strip()}); continue
        jobs[jid]={"id":jid,"name":name,"client":client,"status":status,"quoted":quoted,"estH":estH,"rate":rate,
                   "opened":opened,"due":due,"revenue":0,"laborCost":0,"matExp":0,"actualH":0,"nEntries":0}
    erow=parse_csv(etext)
    if not erow: return {"error":"entries file is empty"}
    ei=hidx(erow[0],["job_id","date","type","description","amount","hours"])
    if ei is None: return {"error":"entries file is missing required columns (job_id, date, type, description, amount, hours)"}
    maxd=None; seen={}
    for r in range(1,len(erow)):
        row=erow[r]
        def c(n): return row[ei[n]] if ei[n]<len(row) else ""
        jid=c("job_id").strip(); dk=parse_date(c("date")); typ=c("type").strip().lower()
        desc=c("description").strip(); amtraw=c("amount"); hraw=c("hours")
        if dk is None: hyg.append({"file":"entries","line":r+1,"id":jid,"kind":"INVALID_DATE","detail":c("date").strip()}); continue
        if maxd is None or dk>maxd: maxd=dk
        if typ not in KNOWN_TYPES: hyg.append({"file":"entries","line":r+1,"id":jid,"kind":"UNKNOWN_TYPE","detail":c("type").strip()}); continue
        if jid not in jobs:
            flags.append({"kind":"ORPHAN_ENTRY","id":jid,"date":dstr(dk),"amount":0,
                "detail":'a %s entry%s points at job %s, which is not in the job list'%(typ or "?", (' ("%s")'%desc) if desc else "", jid or "(blank)")})
            continue
        job=jobs[jid]
        if typ=="labor":
            h=parse_hours(hraw)
            if h is None: hyg.append({"file":"entries","line":r+1,"id":jid,"kind":"INVALID_HOURS","detail":hraw.strip()}); continue
            key=jid+"|"+dstr(dk)+"|labor|"+desc+"|"+str(h)
            n=seen.get(key,0)+1; seen[key]=n
            if n>1: flags.append({"kind":"DUPLICATE_ENTRY","id":jid,"date":dstr(dk),"amount":0,"detail":"duplicate labor line on %s: %.2f h \"%s\""%(jid,h/100,desc)}); continue
            job["actualH"]+=h; job["laborCost"]+=rhu(h*job["rate"]/100); job["nEntries"]+=1; continue
        amt=parse_money(amtraw)
        if amt is None: hyg.append({"file":"entries","line":r+1,"id":jid,"kind":"INVALID_AMOUNT","detail":amtraw.strip()}); continue
        key=jid+"|"+dstr(dk)+"|"+typ+"|"+desc+"|"+str(amt)
        n=seen.get(key,0)+1; seen[key]=n
        if n>1: flags.append({"kind":"DUPLICATE_ENTRY","id":jid,"date":dstr(dk),"amount":amt,"detail":"duplicate %s line on %s: %.2f \"%s\""%(typ,jid,amt/100,desc)}); continue
        job["nEntries"]+=1
        if typ=="invoice": job["revenue"]+=amt
        elif typ=="change_order": job["quoted"]+=amt
        elif typ=="payment": pass
        elif typ in COST_TYPES: job["matExp"]+=amt
    asofk=parse_date(asof) if asof is not None else maxd
    jl=sorted(jobs.values(), key=lambda j:j["id"])
    for j in jl:
        j["cost"]=j["laborCost"]+j["matExp"]; j["profit"]=j["revenue"]-j["cost"]
        j["marginBp"]=rhu(j["profit"]*10000/j["revenue"]) if j["revenue"]>0 else None
        j["jobFlags"]=[]
        if j["status"]=="closed":
            if j["profit"]<0:
                j["jobFlags"].append("UNDERWATER")
                flags.append({"kind":"UNDERWATER_JOB","id":j["id"],"date":dstr(j["due"]) if j["due"] else "","amount":j["profit"],
                    "detail":"%s billed %.2f but cost %.2f — lost %.2f"%(j["name"],j["revenue"]/100,j["cost"]/100,abs(j["profit"])/100)})
            elif j["revenue"]>0 and j["marginBp"]<target*100:
                j["jobFlags"].append("THIN_MARGIN")
                flags.append({"kind":"THIN_MARGIN","id":j["id"],"date":dstr(j["due"]) if j["due"] else "","amount":j["profit"],
                    "detail":"%s cleared only %.1f%% — under the %d%% target"%(j["name"],j["marginBp"]/100,target)})
        else:
            if asofk is not None and j["due"] is not None and j["due"]<asofk:
                j["jobFlags"].append("OVERDUE_OPEN")
                flags.append({"kind":"OVERDUE_OPEN","id":j["id"],"date":dstr(j["due"]),"amount":j["cost"],
                    "detail":"%s is still open, past its %s due date, with %.2f already spent"%(j["name"],dstr(j["due"]),j["cost"]/100)})
        if j["estH"]>0 and j["actualH"]>rhu(j["estH"]*(100+laborover)/100):
            j["jobFlags"].append("OVER_LABOR")
            flags.append({"kind":"OVER_LABOR","id":j["id"],"date":"","amount":rhu((j["actualH"]-j["estH"])*j["rate"]/100),
                "detail":"%s burned %.2f h against a %.2f h estimate"%(j["name"],j["actualH"]/100,j["estH"]/100)})
        if j["cost"]>j["quoted"] and j["quoted"]>0: j["jobFlags"].append("OVER_BUDGET")
    S={"jobsTotal":len(jl),"closed":0,"open":0,"revenue":0,"cost":0,"laborCost":0,"matExp":0,"profit":0,"blendedBp":None,
       "underwater":0,"underwaterLoss":0,"winnersProfit":0,"thinMargin":0,"overLabor":0,"overdueOpen":0,"openCost":0,
       "orphanEntries":sum(1 for f in flags if f["kind"]=="ORPHAN_ENTRY"),
       "duplicateEntries":sum(1 for f in flags if f["kind"]=="DUPLICATE_ENTRY"),"hygieneRows":len(hyg)}
    closedRev=0
    for j in jl:
        if j["status"]=="closed":
            S["closed"]+=1; S["revenue"]+=j["revenue"]; S["cost"]+=j["cost"]; S["laborCost"]+=j["laborCost"]; S["matExp"]+=j["matExp"]; S["profit"]+=j["profit"]; closedRev+=j["revenue"]
            if j["profit"]<0: S["underwater"]+=1; S["underwaterLoss"]+=abs(j["profit"])
            else:
                S["winnersProfit"]+=j["profit"]
                if j["marginBp"] is not None and j["marginBp"]<target*100: S["thinMargin"]+=1
        else: S["open"]+=1; S["openCost"]+=j["cost"]
        if "OVER_LABOR" in j["jobFlags"]: S["overLabor"]+=1
        if "OVERDUE_OPEN" in j["jobFlags"]: S["overdueOpen"]+=1
    S["blendedBp"]=rhu(S["profit"]*10000/S["revenue"]) if S["revenue"]>0 else None
    S["lossShareBp"]=rhu(S["underwaterLoss"]*10000/S["winnersProfit"]) if S["winnersProfit"]>0 else (999999 if S["underwaterLoss"]>0 else 0)
    banner=None
    if S["underwater"]>0 and S["lossShareBp"]>bannerloss*100:
        banner="DON'T BID THE NEXT ONE LIKE THE LAST ONE — %d finished job%s lost money, erasing %.1f%% of the profit your other jobs made."%(S["underwater"],"" if S["underwater"]==1 else "s",S["lossShareBp"]/100)
    flags.sort(key=lambda f:(f["kind"],f["id"]))
    jobs_out=[{"id":j["id"],"name":j["name"],"client":j["client"],"status":j["status"],"quoted":j["quoted"],
               "revenue":j["revenue"],"laborCost":j["laborCost"],"matExp":j["matExp"],"cost":j["cost"],"profit":j["profit"],
               "marginBp":j["marginBp"],"estH":j["estH"],"actualH":j["actualH"],
               "due":dstr(j["due"]) if j["due"] else None,"flags":list(j["jobFlags"])} for j in jl]
    return {"hygiene":hyg,"flags":flags,"jobs":jobs_out,"summary":S,"banner":banner,
            "asOf":dstr(asofk) if asofk is not None else None}

if __name__=="__main__":
    j=open(sys.argv[1],encoding="utf-8").read(); e=open(sys.argv[2],encoding="utf-8").read()
    t=int(sys.argv[3]) if len(sys.argv)>3 else 15
    lo=int(sys.argv[4]) if len(sys.argv)>4 and sys.argv[4]!="" else 10
    bl=int(sys.argv[5]) if len(sys.argv)>5 else 15
    ao=sys.argv[6] if len(sys.argv)>6 and sys.argv[6]!="" else None
    print(json.dumps(audit(j,e,t,lo,bl,ao),indent=1))
