The models that only the tablet needs. The others come from the folder models of the web app, see README.txt there.

finder.onnx
  Finds faces in the camera picture (YuNet, March 2023).
  From opencv/opencv_zoo, Copyright (c) 2020 Shiqi Yu. MIT, see LICENSE-MIT.txt here.
  Changed here: the input may have any size.

who.onnx
  Whose face it is: models/ir101.onnx for tablet processors, calculating with 8 bit numbers (Conv and Gemm, set up on
  70 portraits). Its numbers can be compared with those of ir101.onnx. On 35 other faces both recognised everyone, and the
  nearest stranger was as far away (1.07 and 1.06).

mesh.onnx, iris.onnx
  468 points on the face, and the eyelids.
  From @vladmandic/human 3.3.6 (MIT), originally Google MediaPipe (Apache-2.0).
