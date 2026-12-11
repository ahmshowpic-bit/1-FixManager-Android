# Deposit parity proof against the demo API. Start: DEV_DATA_DIR=$(mktemp -d) PORT=4111 SEED=demo npx tsx backend/src/dev/dev-server.ts ; then python3 tests-android/r52-deposit-api-proof.py
import json, urllib.request, urllib.error
API='http://127.0.0.1:4111/api'; TOK='dev-session-token-0123456789'
def call(m,path,body=None):
    req=urllib.request.Request(API+path,method=m,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+TOK,'Content-Type':'application/json'})
    try:
        r=urllib.request.urlopen(req); return r.status,json.load(r)
    except urllib.error.HTTPError as e: return e.code,json.load(e)
ok=bad=0
def check(n,c,x=''):
    global ok,bad
    print(('PASS' if c else 'FAIL'),n,x); ok+=c; bad+=(not c)
# unpriced + deposit
s,r=call('POST','/repairs',{'customer':{'name':'اختبار عربون'},'paidNow':5000}); check('create unpriced with deposit',s in(200,201),str(s)); rid=r['data']['repair']['id'] if s<300 else None
s,r=call('POST',f'/repairs/{rid}/payments',{'amount':3000}); check('unpriced: second deposit accepted',s in(200,201),str(s))
s,r=call('POST',f'/repairs/{rid}/payments',{'amount':70000}); check('unpriced: large third deposit accepted',s in(200,201),str(s))
pid=r['data']['payments'][0]['id'] if s<300 else None
s,r=call('PATCH',f'/repairs/{rid}/payments/{pid}',{'amount':9000}); check('unpriced: payment edit above total accepted',s in(200,201),str(s))
s,r=call('PATCH',f'/repairs/{rid}/pricing',{'laborCost':4000}); check('price set BELOW paid -> rejected (409)',s==409,f"{s} {r.get('error',{}).get('message','')}")
s,r=call('PATCH',f'/repairs/{rid}/pricing',{'laborCost':200000}); check('price set above paid accepted',s in(200,201),str(s))
if s==200: check('remaining is positive now',r['data']['repair']['remaining']>0,str(r['data']['repair']['remaining']))
# priced
s,r=call('POST','/repairs',{'customer':{'name':'اختبار مسعر'},'laborCost':10000,'paidNow':4000}); check('create priced',s in(200,201),str(s)); pr=r['data']['repair']['id']
s,r=call('POST',f'/repairs/{pr}/payments',{'amount':7000}); check('priced: payment above remaining rejected (409)',s==409,str(s))
s,r=call('POST',f'/repairs/{pr}/payments',{'amount':6000}); check('priced: payment equal to remaining accepted',s in(200,201),str(s))
pid2=r['data']['payments'][0]['id'] if s<300 else None
s,r=call('PATCH',f'/repairs/{pr}/payments/{pid2}',{'amount':999999}); check('priced: payment edit above total rejected (409)',s==409,str(s))
s,r=call('POST','/repairs',{'customer':{'name':'اختبار تجاوز'},'laborCost':10000,'paidNow':20000}); check('priced create with deposit above price rejected (409)',s==409,str(s))
print(ok,'passed',bad,'failed')
