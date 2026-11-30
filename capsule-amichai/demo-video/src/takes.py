import sys, json, re, os, numpy as np, soundfile as sf, sherpa_onnx, onnxruntime as ort
sys.path.insert(0, os.path.dirname(__file__))
M, B, N = sys.argv[1], sys.argv[2], int(sys.argv[3])
exec(open(os.path.join(os.path.dirname(__file__),'synth_all.py')).read().split("noa=V(")[0].split("M, B = sys.argv[1], sys.argv[2]")[1])
A=f"{M}/asr"
rec=sherpa_onnx.OnlineRecognizer.from_transducer(tokens=f"{A}/tokens.txt",encoder=f"{A}/encoder.int8.onnx",decoder=f"{A}/decoder.int8.onnx",joiner=f"{A}/joiner.int8.onnx",num_threads=4,sample_rate=16000,feature_dim=80,decoding_method="greedy_search")
def asr(a,sr):
    s=rec.create_stream(); z=lambda t:np.zeros(int(sr*t),dtype='float32')
    s.accept_waveform(sr,z(.5)); s.accept_waveform(sr,a); s.accept_waveform(sr,z(2.5)); s.input_finished()
    while rec.is_ready(s): rec.decode_stream(s)
    return rec.get_result(s)
norm=lambda t: re.sub(r'[^א-ת0-9]','',t)
def cer(a,b):
    a,b=norm(a),norm(b); d=list(range(len(b)+1))
    for i,ca in enumerate(a,1):
        p,d[0]=d[0],i
        for j,cb in enumerate(b,1): p,d[j]=d[j],min(d[j]+1,d[j-1]+1,p+(ca!=cb))
    return d[-1]/max(1,len(b))
noa=V(f"{M}/he_IL-noa-medium.onnx",f"{M}/he_IL-noa-medium.onnx.json",sid=0)
shaul=V(f"{M}/shaul/model.onnx",f"{M}/shaul/config.json")
sc=json.load(open(f"{B}/script.json")); ipa=json.load(open(f"{B}/ipa.json"))
only=sys.argv[4].split(',') if len(sys.argv)>4 else None
os.makedirs(f"{B}/wav",exist_ok=True); rep={}
for si,st in enumerate(sc['steps']):
    for li,(k,disp,sp) in enumerate(st['L']):
        key=f"{si}_{li}"
        if k=='n' or (only and key not in only): continue
        v=shaul if k=='u' else noa; best=None
        for n in range(N):
            ns=[0.667,0.5,0.4,0.6,0.55,0.45,0.35,0.3][n%8]
            ids=np.array([v.ids(ipa[key])],dtype=np.int64)
            f={'input':ids,'input_lengths':np.array([ids.shape[1]],dtype=np.int64),'scales':np.array([ns,1.0,0.7],dtype=np.float32)}
            if 'sid' in v.names: f['sid']=np.array([0],dtype=np.int64)
            a=v.s.run(None,{kk:vv for kk,vv in f.items() if kk in v.names})[0].squeeze().astype(np.float32)
            a=a/max(1e-6,np.abs(a).max())*0.89
            t=asr(a,v.sr); c=cer(t,sp)
            if best is None or c<best[0]: best=(c,a,t)
        sf.write(f"{B}/wav/{key}.wav",best[1],v.sr); rep[key]=(round(best[0],3),best[2])
        print(key,k,round(len(best[1])/v.sr,2),round(best[0],3),best[2],flush=True)
