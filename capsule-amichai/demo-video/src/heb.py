import json, re, numpy as np, onnxruntime as ort, soundfile as sf
from piper.phonemize_hebrew import HebrewPhonemizer
from piper.hebrew.hebrew_ipa import hebrew_to_ipa
NIQ=re.compile("[֑-ׇ]")
_h=None
def ph():
    global _h
    if _h is None: _h=HebrewPhonemizer()
    return _h
def diacritize(text, overrides=None):
    d=ph().diacritizer(text)
    for plain,dotted in (overrides or {}).items():
        out=[]
        for tok in re.split(r'(\s+|[,.:?!״"])', d):
            out.append(dotted if NIQ.sub('',tok)==plain else tok)
        d=''.join(out)
    return d
def ipa(dotted):
    # keep pauses: split on punctuation, phonemize chunks
    parts=re.split(r'([,.:?!])', dotted)
    res=''
    for p in parts:
        if p in {',','.',':','?','!'}: res+= (',' if p==':' else p)+' '
        elif p.strip(): res+=hebrew_to_ipa(p.strip())+' '
    return res.strip()
class Shaul:
    def __init__(self, d):
        self.cfg=json.load(open(f"{d}/config.json")); self.m=self.cfg['phoneme_id_map']
        self.s=ort.InferenceSession(f"{d}/model.onnx", providers=['CPUExecutionProvider'])
    def ids(self, ph):
        m=self.m; L=lambda k:(list(m[k]) if isinstance(m[k],list) else [m[k]])
        ids=L('^')+L('_')
        for c in ph:
            if c in m: ids+=L(c)+L('_')
        return ids+L('$')
    def synth(self, ph, length=1.0):
        ids=np.array([self.ids(ph)],dtype=np.int64)
        names=[i.name for i in self.s.get_inputs()]
        feed={'input':ids,'input_lengths':np.array([ids.shape[1]],dtype=np.int64),'scales':np.array([0.667,length,0.8],dtype=np.float32)}
        a=self.s.run(None,{k:v for k,v in feed.items() if k in names})[0].squeeze()
        return a.astype(np.float32), self.cfg['audio']['sample_rate']
