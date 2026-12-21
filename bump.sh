#!/bin/sh
# Stamp a new version on local script/style links so browsers load fresh copies after each update.
V=$(date +%Y%m%d%H%M)
for f in *.html; do
  sed -i -E "s#(src|href)=\"(config|common|league|courses|brand)\.js(\?v=[0-9]+)?\"#\1=\"\2.js?v=$V\"#g; s#href=\"style\.css(\?v=[0-9]+)?\"#href=\"style.css?v=$V\"#g" "$f"
done
echo "version $V"
