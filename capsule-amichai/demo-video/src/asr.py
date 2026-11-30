import sys, numpy as np, soundfile as sf, sherpa_onnx
M=sys.argv[1]
rec=sherpa_onnx.OnlineRecognizer.from_transducer(tokens=f"{M}/tokens.txt",encoder=f"{M}/encoder.int8.onnx",decoder=f"{M}/decoder.int8.onnx",joiner=f"{M}/joiner.int8.onnx",num_threads=4,sample_rate=16000,feature_dim=80,decoding_method="greedy_search")
for p in sys.argv[2:]:
    a,sr=sf.read(p,dtype='float32')
    if a.ndim>1: a=a.mean(1)
    s=rec.create_stream(); s.accept_waveform(sr,np.zeros(int(sr*0.5),dtype='float32')); s.accept_waveform(sr,a); s.accept_waveform(sr,np.zeros(int(sr*2.5),dtype='float32')); s.input_finished()
    while rec.is_ready(s): rec.decode_stream(s)
    print(p.split('/')[-1],'=>',rec.get_result(s))
