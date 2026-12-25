# What the page contains

This page isn't made or endorsed by Home Assistant or Nabu Casa. No logos are used.

Apache-2.0 (full text in LICENSE-APACHE-2.0.txt):
- Home Assistant frontend 20261125.7, https://github.com/home-assistant/frontend: its components (listed in components.ts) and the design tokens. Changed: translations and Font Awesome icons removed at build time (see build.mjs).
- Material Design Icons 7.4.47, https://github.com/Templarian/MaterialDesign-JS
- Roboto (roboto-fontface 0.10.0), cut down to Latin and Cyrillic characters
- jsQR 1.4.0, https://github.com/cozmo/jsQR (engine/qr.js)
- TensorFlow Lite Micro audio frontend, as packaged in pymicro-features 2.0.2, https://github.com/rhasspy/pymicro-features (engine/features.wasm, compiled unchanged)
- okay_nabu 20241226.3 by Kevin Ahrendt, https://github.com/kahrendt/microWakeWord (data/template.tflite, unchanged; data/start.tflite is domdomegg-nabu, https://github.com/domdomegg/domdomegg-nabu, which was fine-tuned from it; data/listen.bin, which checks that each recording sounds like "Okay Nabu", was fine-tuned from it with public recordings and synthetic voices)
- Room echoes from OpenSLR 28, https://www.openslr.org/28/ (data/background.bin)

Sounds in data/background.bin, stored as audio features or 8-bit audio:
- LibriSpeech, CC BY 4.0, Vassil Panayotov and others, https://www.openslr.org/12/
- Noises from the Freesound part of MUSAN, public domain, via OpenSLR 28
- Synthetic speech made with Piper's LibriTTS-R voice; LibriTTS-R is CC BY 4.0, https://www.openslr.org/141/

Sound after each recording (data/wake.m4a): the Home Assistant Voice Preview Edition's wake sound, CC BY 4.0, (c) 2024 Clayton Charles Tapp, https://www.cctaudio.com/, from https://github.com/esphome/home-assistant-voice-pe/tree/dev/sounds. Converted to AAC.

Web Awesome 3.15.0-ha.1 (Home Assistant's fork) is MIT:

Copyright (c) 2025 Fonticons, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

memoize-one 6.0.0 is MIT, Copyright (c) 2019 Alexander Reardon, https://github.com/alexreardon/memoize-one. Same terms as Web Awesome's licence above.

Lit 3.3.3 is BSD-3-Clause:

BSD 3-Clause License

Copyright (c) 2017 Google LLC. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
qrcode-generator 2.0.4 (engine/qr.js) is MIT, Copyright (c) 2009 Kazuhiko Arase, https://github.com/kazuhikoarase/qrcode-generator. Same terms as Web Awesome's licence above.

Kiss FFT (inside engine/features.wasm) is BSD-3-Clause, Copyright (c) 2003-2010 Mark Borgerding, https://github.com/mborgerding/kissfft. Same terms as Lit's licence above.
