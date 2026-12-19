# Third-Party Software Licenses & Notices

Flow++ uses the following third-party open-source software components. Each component remains licensed under its respective terms, which are reproduced below.

---

## 1. RmlUi (`Flow++/ThirdParty/RmlUi`)
- **Repository:** https://github.com/mikke89/RmlUi
- **License:** MIT License
- **Files included:** Minimal runtime & build subset (`CMakeLists.txt`, `CMake/`, `Include/RmlUi/{Config,Core,Debugger}`, `Source/{Core,Debugger}`, `Backends/` Win32 DX11/GL2 & X11 GL2, and `LICENSE.txt` notices).

```text
MIT License

Copyright (c) 2008-2014 CodePoint Ltd, Shift Technology Ltd, and contributors
Copyright (c) 2019-2026 The RmlUi Team, and contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. RmlUi Embedded Container Libraries (`Flow++/ThirdParty/RmlUi/Include/RmlUi/Core/Containers`)

### A. `robin_hood` unordered map & set
- **Repository:** https://github.com/martinus/robin-hood-hashing
- **License:** MIT License (`Copyright (c) 2018-2020 Martin Ankerl`)

```text
MIT License

Copyright (c) 2018-2020 Martin Ankerl <http://martin.ankerl.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### B. `itlib`
- **Repository:** https://github.com/iboB/itlib
- **License:** MIT License (`Copyright (c) 2016-2019 Chobolabs Inc.`, `Copyright (c) 2020-2023 Borislav Stanimirov`)

```text
MIT License

Copyright(c) 2016-2019 Chobolabs Inc.
Copyright(c) 2020-2023 Borislav Stanimirov

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files(the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and / or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions :

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT.IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

---

## 3. RmlUi Debugger Font Assets (`Flow++/ThirdParty/RmlUi/Source/Debugger`)
- **Fonts:** `'Courier Prime Code'` and `'Courier Prime Code Italic'` (`Copyright (c) 2013, Quote-Unquote Apps`, with Reserved Font Name `Courier Prime`)
- **License:** SIL Open Font License (OFL) Version 1.1 (`http://scripts.sil.org/OFL`)
- **Note:** Full verbatim OFL 1.1 license text is preserved in [Flow++/ThirdParty/RmlUi/Source/Debugger/LICENSE.txt](Flow++/ThirdParty/RmlUi/Source/Debugger/LICENSE.txt). Only applies if `rmlui_debugger` is linked/distributed; core UI builds linking only `rmlui_core` do not embed these font assets.
