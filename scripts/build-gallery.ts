import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

interface ScrapedPost {
	handle: string;
	kind: "p" | "reel";
	shortcode: string;
	post_url: string;
	image_url: string;
	alt: string;
}

interface GalleryPost {
	handle: string;
	handle_label: string;
	shortcode: string;
	post_url: string;
	image_src: string;
	alt: string;
	hash: string;
}

interface PlaywrightPage {
	goto(url: string, opts?: Record<string, unknown>): Promise<{ status(): number } | null>;
	url(): string;
	title(): Promise<string>;
	waitForSelector(selector: string, opts?: Record<string, unknown>): Promise<unknown>;
	waitForTimeout(ms: number): Promise<void>;
	evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
}

interface PlaywrightModule {
	chromium: {
		launch(opts?: Record<string, unknown>): Promise<{
			newContext(opts?: Record<string, unknown>): Promise<{
				newPage(): Promise<PlaywrightPage>;
			}>;
			close(): Promise<void>;
		}>;
	};
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const GALLERY_DIR = path.join(ROOT, "assets", "gallery");
const POSTS_JSON = path.join(GALLERY_DIR, "posts.json");
const GALLERY_HTML = path.join(ROOT, "gallery.html");
const DEFAULT_HANDLES = ["vivabikesaustin", "100bikesforkids"];

function loadPlaywright(): PlaywrightModule {
	const searchBases = [
		ROOT,
		path.resolve(ROOT, "../smb-web/site-rebuild"),
		path.resolve(ROOT, "../smb-web/min-css-lib")
	];
	for (const base of searchBases) {
		try {
			const req = createRequire(path.join(base, "package.json"));
			return req("playwright") as PlaywrightModule;
		} catch {}
	}
	throw new Error("Playwright not found. Install it with: npm install -D playwright");
}

function guessExt(contentType: string | null, url: string): string {
	if (contentType?.includes("webp") || url.includes(".webp")) return "webp";
	if (contentType?.includes("png") || url.includes(".png")) return "png";
	return "jpg";
}

function escapeHtml(str: string): string {
	return str
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function sha256(buf: Buffer): string {
	return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
}

async function scrapeAccount(page: PlaywrightPage, handle: string, maxScrolls = 4): Promise<ScrapedPost[]> {
	const url = `https://www.instagram.com/${handle}/`;
	console.log(`Fetching @${handle}...`);
	const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
	await page.waitForSelector('a[href*="/p/"] img, a[href*="/reel/"] img', { timeout: 15000 }).catch(() => {});
	await page.waitForTimeout(1500);

	const seen = new Map<string, ScrapedPost>();
	const collect = async (): Promise<void> => {
		const items = await page.evaluate((h: string): ScrapedPost[] => {
			const links = [...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')];
			const out: ScrapedPost[] = [];
			for (const a of links) {
				const img = a.querySelector("img");
				if (!img || !img.src) continue;
				const href = a.getAttribute("href") || "";
				const match = href.match(/\/(p|reel)\/([^/?#]+)/);
				if (!match) continue;
				out.push({
					handle: h,
					kind: match[1] as "p" | "reel",
					shortcode: match[2],
					post_url: `https://www.instagram.com/${match[1]}/${match[2]}/`,
					image_url: img.src,
					alt: (img.alt || `Photo from @${h}`).trim()
				});
			}
			return out;
		}, handle);

		for (const item of items) {
			if (!seen.has(item.shortcode)) seen.set(item.shortcode, item);
		}
	};

	await collect();
	for (let i = 0; i < maxScrolls; i++) {
		const prevCount = seen.size;
		await page.evaluate(() => window.scrollBy(0, window.innerHeight * 2));
		await page.waitForTimeout(1500);
		await collect();
		if (seen.size === prevCount) break;
	}

	// Instagram can block with an error status, a login redirect, or an empty 200 page
	const status = res?.status();
	if (!seen.size || status !== 200) {
		console.error(`  HTTP ${status} at ${page.url()} ("${await page.title()}")`);
	}
	console.log(`  Found ${seen.size} posts for @${handle}`);
	return [...seen.values()];
}

async function downloadImage(post: ScrapedPost, refresh: boolean): Promise<{ src: string; hash: string } | null> {
	const prefix = `${post.handle}-${post.shortcode}`;
	if (!refresh) {
		for (const ext of ["jpg", "webp", "png"]) {
			const existing = path.join(GALLERY_DIR, `${prefix}.${ext}`);
			if (fs.existsSync(existing)) {
				return { src: `assets/gallery/${prefix}.${ext}`, hash: sha256(fs.readFileSync(existing)) };
			}
		}
	}

	const res = await fetch(post.image_url, {
		headers: {
			"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
		}
	});
	if (!res.ok) {
		console.warn(`  Skipped ${prefix}: HTTP ${res.status}`);
		return null;
	}

	const ext = guessExt(res.headers.get("content-type"), post.image_url);
	const filename = `${prefix}.${ext}`;
	const buf = Buffer.from(await res.arrayBuffer());
	fs.writeFileSync(path.join(GALLERY_DIR, filename), buf);
	return { src: `assets/gallery/${filename}`, hash: sha256(buf) };
}

function dedupeByHash(posts: GalleryPost[]): GalleryPost[] {
	const seen = new Set<string>();
	return posts.filter((p) => {
		if (seen.has(p.hash)) return false;
		seen.add(p.hash);
		return true;
	});
}

function buildGalleryHtml(posts: GalleryPost[], handles: string[]): string {
	const uniqueAll = dedupeByHash(posts);
	const safeJson = JSON.stringify(posts, null, "\t").replaceAll("</script>", "<\\/script>");
	const filterButtons = [
		`<button type="button" class="filter-btn" class.=".all_btn_class" @click=".show_all">All (${uniqueAll.length})</button>`,
		...handles.map((h) => {
			const count = posts.filter((p) => p.handle === h).length;
			const key = `h_${h}`;
			return `<button type="button" class="filter-btn" class.=".${key}_btn_class" @click=".filter_${key}">@${escapeHtml(h)} (${count})</button>`;
		})
	].join("\n\t\t\t\t\t\t\t\t");

	const filterHandlers = handles
		.map((h) => `\t\t\t\tfilter_h_${h}: () => set_filter("${h}")`)
		.join(",\n");

	const initialBtnState = handles
		.map((h) => `\t\t\t\th_${h}_btn_class: ["filter-btn"]`)
		.join(",\n");

	const updateBtnClasses = handles
		.map((h) => `\t\t\t\tapp.h_${h}_btn_class = active === "${h}" ? ["filter-btn", "is-active"] : ["filter-btn"];`)
		.join("\n");

	return `<!DOCTYPE html>
<html lang="en">
	<head>
		<meta charset="utf-8">
		<meta name="viewport" content="width=device-width, initial-scale=1">
		<title>Gallery | Viva Bikes Austin!</title>
		<meta name="description" content="Photos from Viva Bikes Austin and 100BikesForKids on Instagram.">
		<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🚲</text></svg>">
		<link rel="stylesheet" href="library/min.css">
		<link rel="stylesheet" href="library/theme.css">
		<link rel="stylesheet" href="site.css">
		<link rel="stylesheet" href="gallery.css">
	</head>
	<body>
		<div class="page-group">
			<div class="page-shape"></div>
			<div class="page-group-2">
				<header>
					<div class="header-group">
						<div class="header-shape"></div>
						<div class="shared-group">
							<nav class="nav-menu" aria-label="Site">
								<ul class="nav-list">
									<li class="nav-item"><a class="nav-link" href="index.html">Home</a></li>
									<li class="nav-item"><a class="nav-link" href="about.html">About</a></li>
									<li class="nav-item"><a class="nav-link" href="vision.html">Vision</a></li>
									<li class="nav-item"><a class="nav-link" href="gallery.html">Gallery</a></li>
									<li class="nav-item"><a class="nav-link" href="press.html">Press</a></li>
								</ul>
							</nav>
						</div>
					</div>
				</header>

				<main id="app">
					<section class="gallery-section">
						<div class="gallery-header">
							<h1 class="gallery-heading">Gallery</h1>
							<div class="gallery-filters">
								${filterButtons}
							</div>
						</div>

						<div class="gallery-grid">
							<button type="button" class="gallery-item" :scope=".visible_posts[]" title.=".alt" @click="$.open_lightbox">
								<img src.=".image_src" alt.=".alt" loading="lazy">
								<span class="gallery-badge" :scope=".handle_label"></span>
							</button>
						</div>

						<p class="gallery-caption">
							Follow us on Instagram:
							${handles.map((h) => `<a href="https://www.instagram.com/${escapeHtml(h)}/" target="_blank" rel="noreferrer noopener">@${escapeHtml(h)}</a>`).join(" &bull; ")}
						</p>
					</section>

					<dialog id="lightbox" class="lightbox" @click=".on_backdrop_click">
						<div class="lightbox-media">
							<img src.=".active_post.image_src" alt.=".active_post.alt">
							<button type="button" class="lightbox-nav lightbox-prev" aria-label="Previous photo" @click=".prev_photo">&#8249;</button>
							<button type="button" class="lightbox-nav lightbox-next" aria-label="Next photo" @click=".next_photo">&#8250;</button>
							<button type="button" class="lightbox-close" aria-label="Close" @click=".close_lightbox">&times;</button>
						</div>
						<div class="lightbox-body">
							<div class="lightbox-meta">
								<span class="lightbox-handle" :scope=".active_post.handle_label"></span>
								<a class="lightbox-link" href.=".active_post.post_url" target="_blank" rel="noreferrer noopener">View on Instagram</a>
							</div>
							<p class="lightbox-alt" :scope=".active_post.alt"></p>
						</div>
					</dialog>
				</main>

				<footer>
					<div class="footer-group">
						<div class="footer-shape"></div>
						<div class="shared-group">
							<p class="footer-text">© 2026 by VivaBikesAustin.org</p>
						</div>
					</div>
				</footer>
			</div>
		</div>

		<script src="js/vivy.js"></script>
		<script>
			const ALL_POSTS = ${safeJson};
			const UNIQUE_POSTS = (() => {
				const seen = new Set();
				return ALL_POSTS.filter((p) => {
					if (seen.has(p.hash)) return false;
					seen.add(p.hash);
					return true;
				});
			})();

			const dialog = document.getElementById("lightbox");

			function set_filter(active) {
				app.visible_posts = active === "all"
					? UNIQUE_POSTS
					: ALL_POSTS.filter((p) => p.handle === active);
				app.all_btn_class = active === "all" ? ["filter-btn", "is-active"] : ["filter-btn"];
${updateBtnClasses}
			}

			const app = vivy(document.getElementById("app"), {
				visible_posts: UNIQUE_POSTS,
				active_index: 0,
				active_post: UNIQUE_POSTS[0] || { image_src: "", alt: "", handle_label: "", post_url: "" },
				all_btn_class: ["filter-btn", "is-active"],
${initialBtnState},
				show_all: () => set_filter("all"),
${filterHandlers},
				open_lightbox: (_e, post) => {
					const idx = app.visible_posts.findIndex((p) => p.shortcode === post.shortcode);
					app.active_index = idx >= 0 ? idx : 0;
					app.active_post = app.visible_posts[app.active_index];
					dialog.showModal();
				},
				close_lightbox: () => dialog.close(),
				on_backdrop_click: (e) => { if (e.target === dialog) dialog.close(); },
				prev_photo: () => {
					const n = app.visible_posts.length;
					if (!n) return;
					app.active_index = (app.active_index - 1 + n) % n;
					app.active_post = app.visible_posts[app.active_index];
				},
				next_photo: () => {
					const n = app.visible_posts.length;
					if (!n) return;
					app.active_index = (app.active_index + 1) % n;
					app.active_post = app.visible_posts[app.active_index];
				}
			});
		</script>
	</body>
</html>
`;
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const refresh = args.includes("--refresh");
	const handles = args.filter((a) => !a.startsWith("--"));
	const targetHandles = handles.length ? handles : DEFAULT_HANDLES;

	fs.mkdirSync(GALLERY_DIR, { recursive: true });

	const { chromium } = loadPlaywright();
	const browser = await chromium.launch({ headless: true });
	const context = await browser.newContext({
		viewport: { width: 1280, height: 900 },
		userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	});
	const page = await context.newPage();

	const scraped = new Map<string, ScrapedPost[]>();
	try {
		for (const handle of targetHandles) {
			const items = await scrapeAccount(page, handle).catch((err: unknown) => {
				console.error(`  Could not load @${handle}:`, err);
				return [];
			});
			scraped.set(handle, items);
		}
	} finally {
		await browser.close();
	}

	const existing: GalleryPost[] = fs.existsSync(POSTS_JSON) ? JSON.parse(fs.readFileSync(POSTS_JSON, "utf8")) : [];
	const posts: GalleryPost[] = [];
	const seenCodes = new Set<string>();
	for (const [handle, items] of scraped) {
		if (!items.length) {
			console.error(`No posts fetched for @${handle}; keeping its existing photos.`);
			process.exitCode = 1;
			posts.push(...existing.filter((p) => p.handle === handle));
			continue;
		}
		for (const item of items) {
			if (seenCodes.has(item.shortcode)) continue;
			seenCodes.add(item.shortcode);
			const downloaded = await downloadImage(item, refresh);
			if (!downloaded) {
				process.exitCode = 1;
				const old = existing.find((p) => p.shortcode === item.shortcode);
				if (old) posts.push(old);
				continue;
			}
			posts.push({
				handle: item.handle,
				handle_label: `@${item.handle}`,
				shortcode: item.shortcode,
				post_url: item.post_url,
				image_src: downloaded.src,
				alt: item.alt,
				hash: downloaded.hash
			});
		}
	}

	fs.writeFileSync(POSTS_JSON, JSON.stringify(posts, null, "\t") + "\n");
	fs.writeFileSync(GALLERY_HTML, buildGalleryHtml(posts, targetHandles));
	console.log(`Generated gallery.html with ${posts.length} posts (${dedupeByHash(posts).length} unique).`);
}

main().catch((err: unknown) => {
	console.error(err);
	process.exit(1);
});
