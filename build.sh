set -e
rm -rf dist && mkdir dist && cp -r static/* dist/
npx esbuild src/content.js --bundle --format=iife --target=chrome110 --outfile=dist/content.js
npx esbuild src/popup.js --bundle --format=iife --target=chrome110 --outfile=dist/popup.js
npx esbuild src/focus.js --bundle --format=iife --target=chrome110 --outfile=dist/focus.js
npx esbuild src/sound-main.js --bundle --format=iife --target=chrome110 --outfile=dist/sound-main.js
