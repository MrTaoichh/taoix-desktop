import mmap, re, hashlib, os, json, collections
exe=r'C:\Users\张涛\AppData\Roaming\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe'
size=os.path.getsize(exe)
print('binary',size,'bytes')
h=hashlib.sha256()
with open(exe,'rb') as f:
    for chunk in iter(lambda:f.read(8*1024*1024),b''): h.update(chunk)
print('sha256',h.hexdigest())
with open(exe,'rb') as f:
    mm=mmap.mmap(f.fileno(),0,access=mmap.ACCESS_READ)
    # ASCII URLs
    urls=collections.Counter()
    pat=re.compile(rb'https?://[A-Za-z0-9._~:/?#\[\]@!$&\'()*+,;=%-]{4,200}')
    for m in pat.finditer(mm):
        s=m.group().decode('ascii','ignore').rstrip('.,;)\'"')
        urls[s]+=1
    print('URL matches',len(urls))
    hosts=collections.Counter()
    for u in urls:
        mm2=re.match(r'https?://([^/]+)',u)
        if mm2: hosts[mm2.group(1)]+=1
    print('top hosts:')
    for host,c in hosts.most_common(40): print(' ',c,host)
    o=open('reverse-codex/binary_urls.txt','w',encoding='utf-8')
    for u,c in sorted(urls.items()): o.write(f'{c}\t{u}\n')
    o.close()
    print('\nselected URLs:')
    keys=('codex/responses','/responses','oauth','auth.openai','chatgpt.com','api.openai.com','statsig','feature','models','wham','usage','rate_limits','app-server')
    selected=[u for u in urls if any(k in u.lower() for k in keys) and not any(x in u for x in ('schema','json-schema','w3.org','example.com'))]
    for u in sorted(selected, key=lambda x:(-len(x),x))[:120]: print(' ',urls[u],u[:220])
    mm.close()
