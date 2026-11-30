import sys, json, numpy as np, soundfile as sf
B=sys.argv[1]; FPS=30; SR=22050
sc=json.load(open(f"{B}/script.json"))
INTRO=3.4; OUTRO=5.5; LEAD=0.9; HOLD=3.0; GAP_UA=0.55; GAP_AU=0.6; NOTE=1.7
def tone(f,d,dec):
    t=np.arange(int(SR*d))/SR; return np.sin(2*np.pi*f*t)*np.exp(-t*dec)*(1-np.exp(-t*400))
def chime():
    a=np.zeros(int(SR*1.0),dtype=np.float32); n1=0.3*tone(880,0.8,6); n2=0.26*tone(1318.5,0.85,5); o=int(SR*0.13)
    a[:len(n1)]+=n1; a[o:o+len(n2)]+=n2[:len(a)-o]; return a
clips=[(0.35,chime()*0.7,'n')]; steps=[]; t=INTRO
for si,st in enumerate(sc['steps']):
    s0=t; t+=LEAD; lines=[]
    for li,(k,disp,sp) in enumerate(st['L']):
        if lines: t+= GAP_UA if lines[-1]['k']=='u' else GAP_AU
        if k=='n':
            lines.append({'k':k,'text':disp,'start':round(t,3),'end':round(t+NOTE,3)}); clips.append((t,chime(),'n')); t+=NOTE; continue
        a,sr=sf.read(f"{B}/wav/{si}_{li}.wav",dtype='float32'); assert sr==SR
        d=len(a)/SR; lines.append({'k':k,'text':disp,'start':round(t,3),'end':round(t+d,3)}); clips.append((t,a,k)); t+=d
    t+=HOLD; steps.append({**{k:v for k,v in st.items() if k!='L'},'start':round(s0,3),'end':round(t,3),'lines':lines,'whyAt':round(lines[-1]['end']+0.35,3)})
total=t+OUTRO
mix=np.zeros(int(total*SR)+SR,dtype=np.float32); who=np.zeros(len(mix),dtype=np.int8)
for st,a,k in clips:
    i=int(st*SR); g=0.55 if k=='n' else 1.0
    mix[i:i+len(a)]+=a*g
    if k!='n': who[i:i+len(a)]=1
mix=np.clip(mix,-1,1)
sf.write(f"{B}/audio.wav",mix,SR)
nf=int(total*FPS); hop=SR//FPS; env=[]
for f in range(nf):
    seg=mix[f*hop:(f+1)*hop]; env.append(float(np.sqrt(np.mean(seg**2))) if len(seg) else 0.0)
env=np.array(env); env=np.clip(env/ (np.percentile(env[env>0],95) or 1),0,1)
json.dump({'fps':FPS,'total':round(total,3),'intro':INTRO,'outro':OUTRO,'steps':steps,'env':[round(x,3) for x in env]},open(f"{B}/timeline.json",'w'),ensure_ascii=False)
print('total',round(total,2),'frames',nf)
for s in steps: print(s['t'],s['start'],s['end'],[ (l['k'],l['start'],l['end']) for l in s['lines']])
