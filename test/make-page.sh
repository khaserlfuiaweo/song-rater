#!/bin/sh
# Rebuilds test/index.html from index.html. Run it after changing index.html:
#   sh test/make-page.sh
cd "$(dirname "$0")/.." || exit 1
sed -e 's#<meta charset="utf-8">#<meta charset="utf-8"><meta name="robots" content="noindex">#' \
    -e 's#<title>Song showdown</title>#<title>Song showdown (test)</title>#' \
    -e 's#href="style.css"#href="../style.css"#' \
    -e 's#<script src="config.js"></script>#<script src="mock.js"></script><script src="../config.js"></script>#' \
    -e 's#<script src="app.js"></script>#<script src="../app.js"></script>#' \
    index.html > test/index.html
echo "Made test/index.html"
