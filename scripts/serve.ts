import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.PORT || process.argv[2] || 4321);

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".avif": "image/avif",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
	".ico": "image/x-icon"
};

const server = http.createServer((req, res) => {
	const rawPath = (req.url || "/").split("?")[0];
	const relPath = rawPath === "/" ? "index.html" : decodeURIComponent(rawPath).replace(/^\/+/, "");
	const filePath = path.resolve(ROOT, relPath);

	if (!filePath.startsWith(ROOT)) {
		res.writeHead(403);
		res.end("Forbidden");
		return;
	}

	if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
		res.writeHead(404);
		res.end("Not found");
		return;
	}

	const ext = path.extname(filePath).toLowerCase();
	res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
	fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, "127.0.0.1", () => {
	console.log(`Serving Viva Bikes Austin at http://127.0.0.1:${PORT}`);
});
