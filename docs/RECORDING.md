# Recording the demo GIF

The README shows `assets/demo.gif`.

## Automatic (recommended)

`scripts/demo/record.js` regenerates it: it runs the real grid code in headless Chrome with the files in
`samples/`, clicks and types through the demo, and builds the GIF with ffmpeg.

```sh
npm run compile
npm install --no-save puppeteer-core
node scripts/demo/record.js        # CHROME_PATH=/path/to/chrome if needed
```

Edit the steps near the end of the script to change the demo.

## Manual screen recording

Keep it short (10–15 s), about 1000 px wide and under 5 MB.

## Setup

1. Press **F5** (or install the `.vsix`) so VS Code opens the `samples/` folder.
2. Use a dark theme, zoom in once (`Ctrl+=`), close the side bar except the Explorer, hide the minimap.
3. Make the window about 1000×600.

## Script

1. Click `sales.xlsx` in the Explorer: it opens as a grid.
2. Click the **Team** tab, then back to **Sales 2026**.
3. Type `Laptop` in the filter box, then clear it.
4. Click cell **D3**, type `99`, press `Enter`, then `Ctrl+S`.
5. Open `customers.csv`, click the table icon in the title bar, then **Open as Text** to switch back.

## Record and convert

Record with [Kooha](https://github.com/SeaDve/Kooha) or [Peek](https://github.com/phw/peek), or with ffmpeg
(X11; adjust the size and position to the window):

```sh
ffmpeg -video_size 1000x600 -framerate 15 -f x11grab -i :0.0+100,100 demo.mp4
```

Convert to a GIF with a good palette:

```sh
ffmpeg -i demo.mp4 -vf "fps=12,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" assets/demo.gif
```

Save it as `assets/demo.gif`.
