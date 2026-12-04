# Draft page for the Doom Jr. magic mode (owner 2026-12-05): src/magic_head.html + engine + network + src/magic.js
# -> ../magic.html, with the same doctype/charset wrapper as the main page (see make_site.py)
strip = lambda s: s.replace('if (typeof module !== "undefined") module.exports = GoEngine;\n', '').replace('if (typeof module !== "undefined") module.exports = GoFeatures;\n', '').replace('if (typeof module !== "undefined") module.exports = GoTFNet;\n', '').replace('if (typeof module !== "undefined") module.exports = GoNNAI;\n', '')
head = open('magic_head.html').read()
i = head.index('<section ')
js = "\n".join(strip(open(f).read()) for f in ['engine.js', 'features.js', 'tfnet.js', 'nnai.js'])
page = ('<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
        + head[:i] + '</head><body>' + head[i:]
        + '<script src="tf.min.js"></script>\n<script src="tf-backend-wasm.min.js"></script>\n<script>\n' + js + '\n</script>\n<script>\n' + open('magic.js').read() + '\n</script>\n</body></html>')
open('../magic.html', 'w').write(page)
