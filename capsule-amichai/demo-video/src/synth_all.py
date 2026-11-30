import sys, json, numpy as np, onnxruntime as ort, soundfile as sf
M, B = sys.argv[1], sys.argv[2]
class V:
    def __init__(s, onnx, cfg, sid=None, length=1.0):
        s.c=json.load(open(cfg)); s.m=s.c['phoneme_id_map']; s.sid=sid; s.length=length
        s.s=ort.InferenceSession(onnx, providers=['CPUExecutionProvider']); s.names=[i.name for i in s.s.get_inputs()]
        s.sr=s.c['audio']['sample_rate']
    def L(s,k): v=s.m[k]; return list(v) if isinstance(v,list) else [v]
    def ids(s, p):
        out=s.L('^')+s.L('_'); miss=set()
        for ch in p:
            if ch in s.m: out+=s.L(ch)+s.L('_')
            else: miss.add(ch)
        if miss: print('  missing',miss)
        return out+s.L('$')
    def synth(s, p):
        ids=np.array([s.ids(p)],dtype=np.int64)
        f={'input':ids,'input_lengths':np.array([ids.shape[1]],dtype=np.int64),'scales':np.array([0.667,s.length,0.8],dtype=np.float32)}
        if 'sid' in s.names: f['sid']=np.array([s.sid or 0],dtype=np.int64)
        return s.s.run(None,{k:v for k,v in f.items() if k in s.names})[0].squeeze().astype(np.float32)
noa=V(f"{M}/he_IL-noa-medium.onnx",f"{M}/he_IL-noa-medium.onnx.json",sid=0,length=float(sys.argv[3]))
shaul=V(f"{M}/shaul/model.onnx",f"{M}/shaul/config.json",length=float(sys.argv[4]))
sc=json.load(open(f"{B}/script.json")); ipa=json.load(open(f"{B}/ipa.json"))
import os; os.makedirs(f"{B}/wav",exist_ok=True)
for si,st in enumerate(sc['steps']):
    for li,(k,disp,sp) in enumerate(st['L']):
        key=f"{si}_{li}"
        if k=='n': continue
        v=shaul if k=='u' else noa
        a=v.synth(ipa[key]); a=a/max(1e-6,np.abs(a).max())*0.89
        sf.write(f"{B}/wav/{key}.wav",a,v.sr); print(key,k,round(len(a)/v.sr,2))
