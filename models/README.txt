Models that run in the browser. Nothing is sent out.

ir101.onnx
  Whose face it is, as 512 numbers (CurricularFace, a ResNet-101 trained on the Glint360K pictures).
  From iic/cv_ir101_facerecognition_cfglint on ModelScope, made with Tencent/TFace. Apache-2.0.
  Changed here: converted to ONNX, with the weights stored as 8 bit numbers.

The others belong to the real face check:

fasnet_v2.onnx, fasnet_v1se.onnx
  Real face, photo or screen, judged from skin texture (MiniFASNet).
  From minivision-ai/Silent-Face-Anti-Spoofing, ONNX files by yakhyo/face-anti-spoofing. Apache-2.0.

device.onnx
  Finds a phone, tablet, monitor, frame or paper around the face (D-FINE small, Objects365).
  From Peterande/D-FINE, ONNX file by onnx-community/dfine_s_obj365-ONNX. Apache-2.0.

facemesh.json, facemesh.bin
  468 points on the face, used to see the head turn in 3D and to line the face up for ir101.
iris.json, iris.bin
  Eyelids and iris, used to see a blink.
  Both from @vladmandic/human 3.3.6 (MIT), originally Google MediaPipe (Apache-2.0).

Licence texts: LICENSE-APACHE-2.0.txt and LICENSE-MIT.txt in this folder.
