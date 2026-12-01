#!/usr/bin/env python3
"""Builds the single-page claude.ai artifact variant of web/ into OUTDIR.

The artifact sandbox blocks fetches to other hosts and only serves a few file
types, so: CSS is inlined, OCR language data ships as base64 .txt files and is
fed to Tesseract by scripts/artifact/tessworker.js, saving goes through the
`downloads` capability, and there is no service worker.
Usage: build_artifact.py OUTDIR
"""
import base64, pathlib, shutil, sys, urllib.request

root = pathlib.Path(__file__).resolve().parent.parent
web, out = root / 'web', pathlib.Path(sys.argv[1])
(out / 'lib').mkdir(parents=True, exist_ok=True)
(out / 'tess').mkdir(exist_ok=True)

html, css = (web / 'index.html').read_text(), (web / 'style.css').read_text()
dark = "--bg:#121214;--fg:#ececf1;--muted:#9a9aa6;--card:#1c1c20;--line:#33333a;--accent:#8c9eff;--accent-fg:#101018"
old = "@media (prefers-color-scheme:dark){:root{" + dark + "}}"
assert old in css, 'dark tokens block changed; update build_artifact.py'
css = css.replace(old, '@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){' + dark + ';color-scheme:dark}}\n'
                  ':root[data-theme="dark"]{' + dark + ';color-scheme:dark}')
body = html[html.index('<header>'):html.index('<script type="module"')]
gutter = 'max(16px,env(safe-area-inset-left,0px))', 'max(16px,env(safe-area-inset-right,0px))'
(out / 'index.html').write_text(f'''<title>DocuScan</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
{css}
header,main{{padding-left:{gutter[0]};padding-right:{gutter[1]}}}
body{{background:var(--bg);color:var(--fg)}}
</style>
{body}
<script src="https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js"></script>
<script type="module" src="app.js"></script>
''')

for f in ('pipeline', 'pdf', 'store', 'scanner'):
    shutil.copy(web / 'lib' / f'{f}.js', out / 'lib' / f'{f}.js')

ocr = (web / 'lib/ocr.js').read_text()
a = "const LANG_PATH = 'https://cdn.jsdelivr.net/gh/naptha/tessdata@gh-pages/4.0.0_best_int';"
assert a in ocr
ocr = ocr.replace(a, "const LANG_PATH = new URL('tess', document.baseURI).href; // served by tessworker.js")
b = "      langPath: LANG_PATH,\n"
assert b in ocr
ocr = ocr.replace(b, b + "      workerPath: new URL('tessworker.js', document.baseURI).href,\n      workerBlobURL: false,\n")
(out / 'lib/ocr.js').write_text(ocr)
shutil.copy(root / 'scripts/artifact/tessworker.js', out / 'tessworker.js')

for lang in ('eng', 'ita'):
    dst = out / 'tess' / f'{lang}.b64.txt'
    if not dst.exists():
        url = f'https://cdn.jsdelivr.net/gh/naptha/tessdata@gh-pages/4.0.0_best_int/{lang}.traineddata.gz'
        dst.write_text(base64.b64encode(urllib.request.urlopen(url, timeout=120).read()).decode())

app = (web / 'app.js').read_text()
reps = [
 ("        ocr = await recognise(r.ocrCanvas, s.lang, m => {\n          if (m.status === 'recognizing text') setProgress((i + m.progress) / pages.length);\n          else if (m.status?.startsWith('loading')) setStatus(`Loading ${s.lang} language data (first time only)…`);\n        });\n        texts.push(ocr.text);",
  "        try {\n          ocr = await recognise(r.ocrCanvas, s.lang, m => {\n            if (m.status === 'recognizing text') setProgress((i + m.progress) / pages.length);\n            else if (m.status?.startsWith('loading')) setStatus(`Loading ${s.lang} language data (first time only)…`);\n          });\n          texts.push(ocr.text);\n        } catch (e) { console.error(e); ocrFailed = e.message || String(e); }"),
 ("    const missing = [];", "    const missing = [];\n    let ocrFailed = '';"),
 ("setStatus(warn ? 'Saved.' + warn : eff < s.dpi ?", "setStatus(warn ? 'Saved.' + warn : ocrFailed ? 'Saved, but text recognition failed (' + ocrFailed + '). The PDF has no searchable text.' : eff < s.dpi ?"),
 ("async function shareDoc(d) {\n  const files",
  "async function shareDoc(d) {\n  try {\n    const dl = await window.claude?.use?.('downloads');\n    if (dl) {\n      for (const f of d.files) await dl.save({ filename: f.name, data: f.blob });\n      return;\n    }\n  } catch (e) { if (e?.code === 'declined') return; setStatus('Could not save: ' + (e?.message || e)); }\n  const files"),
 ("if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});\n", ""),
]
for old, new in reps:
    assert old in app, 'app.js changed; update build_artifact.py: ' + old[:50]
    app = app.replace(old, new)
(out / 'app.js').write_text(app)
print('artifact built in', out)
