// Records assets/demo.gif: runs the real grid (media/viewer.js) in headless Chrome with sample data loaded by
// the extension's own code, scripts the clicks and typing, and turns the screenshots into a GIF with ffmpeg.
//
// Usage: npm run compile && npm install --no-save puppeteer-core && node scripts/demo/record.js
// Needs Chrome (set CHROME_PATH if it is not /usr/bin/google-chrome) and ffmpeg.
const Module = require("module");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "../..");
const SAMPLES = path.join(ROOT, "samples");
const FRAMES = fs.mkdtempSync(path.join(os.tmpdir(), "sheet-viewer-demo-"));

// Minimal stand-in for the VS Code API, enough to load files with SheetDocument and build the page HTML.
class EventEmitter {
	constructor() {
		this.listeners = [];
		this.event = f => (this.listeners.push(f), { dispose() {} });
	}
	fire(e) {
		this.listeners.forEach(f => f(e));
	}
	dispose() {}
}
const Uri = {
	file: p => ({ path: p, toString: () => "file://" + p }),
	joinPath: (u, ...parts) => Uri.file(path.join(u.path, ...parts)),
};
const originalLoad = Module._load;
Module._load = function (request, ...args) {
	if (request === "vscode") {
		return { EventEmitter, Uri, workspace: { fs: { readFile: async u => new Uint8Array(fs.readFileSync(u.path)) } } };
	}
	return originalLoad.call(this, request, ...args);
};
const { SheetDocument } = require(path.join(ROOT, "out", "sheet-document.js"));
const { SheetEditorProvider } = require(path.join(ROOT, "out", "sheet-editor.js"));
const puppeteer = require("puppeteer-core");

const settle = ms => new Promise(resolve => setTimeout(resolve, ms));

async function loadMessage(file) {
	const doc = await SheetDocument.create(Uri.file(path.join(SAMPLES, file)));
	return { type: "load", fileName: doc.fileName, sheets: doc.sheets, editable: doc.editable, isCsv: doc.kind === "csv" };
}

(async () => {
	const xlsx = await loadMessage("sales.xlsx");
	const csv = await loadMessage("customers.csv");

	// Build the page with the extension's own HTML, plus a stylesheet with VS Code's dark theme colors.
	const provider = new SheetEditorProvider({ extensionUri: Uri.file(ROOT) });
	const webview = { cspSource: "file:", asWebviewUri: u => "file://" + u.path };
	let html = provider.getHtml(webview, Uri.file(path.join(ROOT, "media")));
	html = html.replace("</head>", `<link href="file://${path.join(__dirname, "theme.css")}" rel="stylesheet"></head>`);
	const pagePath = path.join(FRAMES, "page.html");
	fs.writeFileSync(pagePath, html);

	const browser = await puppeteer.launch({
		executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
		headless: true,
		args: ["--allow-file-access-from-files", "--font-render-hinting=none"],
	});
	const page = await browser.newPage();
	await page.setViewport({ width: 1000, height: 560, deviceScaleFactor: 1 });
	await page.evaluateOnNewDocument(data => {
		window.__LOAD__ = data;
		window.acquireVsCodeApi = () => ({
			getState: () => null,
			setState() {},
			postMessage(message) {
				if (message.type === "ready") {
					setTimeout(() => window.postMessage(window.__LOAD__, "*"));
				}
			},
		});
	}, xlsx);
	await page.goto("file://" + pagePath);
	await page.waitForSelector("tbody td");

	// Editor tabs above the grid, and a visible mouse cursor (headless screenshots have none).
	await page.evaluate(() => {
		const tabs = document.createElement("div");
		tabs.className = "vs-tabs";
		tabs.innerHTML =
			'<div class="vs-tab active" id="t-xlsx"><span class="ico"></span>sales.xlsx</div>' +
			'<div class="vs-tab" id="t-csv"><span class="ico csv"></span>customers.csv</div>';
		document.body.prepend(tabs);
		const cursor = document.createElement("div");
		cursor.id = "fake-cursor";
		cursor.innerHTML =
			'<svg width="22" height="22" viewBox="0 0 22 22"><path d="M2 1 L2 17 L6.5 13 L9.5 20 L12.5 18.8 L9.6 12 L15.5 12 Z" fill="#fff" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/></svg>';
		document.body.appendChild(cursor);
		window.dispatchEvent(new Event("resize"));
	});

	let frame = 0;
	let cx = 700;
	let cy = 420;
	const snap = async (count = 1) => {
		for (let i = 0; i < count; i++) {
			await page.screenshot({ path: path.join(FRAMES, `f${String(frame++).padStart(4, "0")}.png`) });
		}
	};
	const setCursor = (x, y, down = false) =>
		page.evaluate(
			(x, y, down) => {
				const cursor = document.getElementById("fake-cursor");
				cursor.style.transform = `translate(${x}px, ${y}px)`;
				cursor.classList.toggle("down", down);
			},
			x,
			y,
			down
		);
	const moveTo = async (x, y, steps = 7) => {
		const sx = cx;
		const sy = cy;
		for (let i = 1; i <= steps; i++) {
			const t = i / steps;
			const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
			await setCursor(sx + (x - sx) * ease, sy + (y - sy) * ease);
			await snap();
		}
		cx = x;
		cy = y;
	};
	const center = async selector => {
		const box = await (await page.$(selector)).boundingBox();
		return [box.x + Math.min(box.width / 2, 40), box.y + box.height / 2];
	};
	const click = async (selector, hold = 4) => {
		const [x, y] = await center(selector);
		await moveTo(x, y);
		await setCursor(x, y, true);
		await page.mouse.click(x, y);
		await settle(60);
		await snap();
		await setCursor(x, y, false);
		await snap(hold);
	};
	const type = async text => {
		for (const ch of text) {
			await page.keyboard.type(ch);
			await settle(30);
			await snap();
		}
	};

	// The demo, at 10 frames per second.
	await setCursor(cx, cy);
	await snap(10);
	// Sheet tabs
	await click(".tabs .tab:nth-child(2)", 10);
	await click(".tabs .tab:nth-child(1)", 6);
	// Filter rows
	await click("#search", 2);
	await type("Laptop");
	await settle(250);
	await snap(12);
	await page.keyboard.down("Control");
	await page.keyboard.press("a");
	await page.keyboard.up("Control");
	await page.keyboard.press("Backspace");
	await settle(250);
	await snap(5);
	// Whole row, whole column
	await click('tbody tr[data-row="2"] th.row-num', 9);
	await click('thead tr.letters th[data-col="3"]', 9);
	// Edit a cell
	await click('tbody tr[data-row="3"] td[data-col="3"]', 4);
	await type("99");
	await snap(4);
	await page.keyboard.press("Enter");
	await settle(50);
	await snap(4);
	await click('tbody tr[data-row="3"] td[data-col="3"]', 10);
	// Switch to the CSV file
	const [tx, ty] = await center("#t-csv");
	await moveTo(tx, ty);
	await page.evaluate(data => {
		document.getElementById("t-xlsx").classList.remove("active");
		document.getElementById("t-csv").classList.add("active");
		window.postMessage(data, "*");
	}, csv);
	await settle(100);
	await snap(8);
	await click('tbody tr[data-row="3"] td[data-col="5"]', 14);
	await browser.close();

	const gif = path.join(ROOT, "assets", "demo.gif");
	execFileSync(
		"ffmpeg",
		[
			"-loglevel", "error", "-y",
			"-framerate", "10",
			"-i", path.join(FRAMES, "f%04d.png"),
			"-vf", "split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle",
			"-loop", "0",
			gif,
		],
		{ stdio: "inherit" }
	);
	console.log(`Wrote ${gif} (${frame} frames). Frames kept in ${FRAMES}`);
})();
