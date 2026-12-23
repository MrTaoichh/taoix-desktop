import json,os,subprocess,threading,time
from pathlib import Path
root=Path('reverse-codex').resolve(); ws=root.parent
exe=Path(os.environ['APPDATA'])/'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
env=os.environ.copy(); env['CODEX_HOME']=str(ws/'.codex-probe')
p=subprocess.Popen([str(exe),'app-server','--listen','stdio://'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env,cwd=str(ws))
out=[]
def reader():
 for line in iter(p.stdout.readline,b''):
  out.append(line)
  print('OUT:',line.decode('utf-8','replace').rstrip()[:1500])
threading.Thread(target=reader,daemon=True).start()
def send(x):
 print('SEND:',json.dumps(x)[:500]); p.stdin.write((json.dumps(x)+'\n').encode()); p.stdin.flush()
send({'id':1,'method':'initialize','params':{'clientInfo':{'name':'reverse-probe','version':'0.1'},'capabilities':{'experimentalApi':True}}})
time.sleep(4)
send({'method':'initialized'})
time.sleep(2)
send({'id':2,'method':'config/read','params':{}})
time.sleep(4)
p.stdin.close()
time.sleep(1)
p.terminate()
try: p.wait(timeout=5)
except: p.kill()
err=p.stderr.read().decode('utf-8','replace'); print('STDERR:',err[:2000]); print('LINES',len(out))
(root/'app-server-initialize.jsonl').write_bytes(b''.join(out))
