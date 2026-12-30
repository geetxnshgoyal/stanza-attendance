Three small models that only the tablet needs. The others come from the folder models of the web app, see README.txt there.

finder.onnx
  Finds faces in the camera picture (YuNet, March 2023).
  From opencv/opencv_zoo, Copyright (c) 2020 Shiqi Yu. MIT, see LICENSE-MIT.txt here.
  Changed here: the input may have any size.

mesh.onnx, iris.onnx
  The same as facemesh and iris in the web app, stored in another format.
  From @vladmandic/human 3.3.6 (MIT), originally Google MediaPipe (Apache-2.0).
