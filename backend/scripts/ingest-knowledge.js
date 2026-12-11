"use strict";
/**
 * Reads docs/knowledge-base/*.md, splits into ~800-char chunks, embeds with Gemini and
 * replaces the rows of each document (by DocSlug) in Knowledge_Chunks.
 *   node scripts/ingest-knowledge.js            # real run (needs DB + GEMINI_API_KEY)
 *   node scripts/ingest-knowledge.js --dry-run  # only parse + chunk, no DB, no network
 *   node scripts/ingest-knowledge.js --force    # re-embed even if content unchanged
 */
require("dotenv").config({
  path: require("node:path").resolve(__dirname, "../.env"),
});
const fs = require("node:fs");
const path = require("node:path");
const { loadConfig } = require("../src/config");
const { parseFrontmatter, splitMarkdown } = require("../src/utils/chunker");

const KB_DIR = path.resolve(__dirname, "../../docs/knowledge-base");
const REVIEW = ["pending-veterinary-review", "approved", "rejected"];
const SLUG_MAX = 50;

/**
 * Hàm thuần: quyết định trạng thái ghi và có cần embed không.
 * Export để test được mà không cần Gemini.
 *
 * @param {object} opts
 * @param {string} opts.slug
 * @param {string} opts.frontmatterStatus - reviewStatus từ frontmatter
 * @param {Array<string>} opts.newChunkContents - nội dung chunk mới
 * @param {object|null} opts.existingDoc - kết quả findDoc (null nếu chưa có)
 * @param {boolean} opts.force - cờ --force
 * @returns {{ needsEmbed: boolean, reviewStatus: string, reason: string }}
 */
function decideIngest({
  slug,
  frontmatterStatus,
  newChunkContents,
  existingDoc,
  force,
}) {
  // Tài liệu mới/đã đổi luôn vào pending, bất kể frontmatter
  if (!existingDoc) {
    let reviewStatus = "pending-veterinary-review";
    if (
      frontmatterStatus &&
      frontmatterStatus !== "pending-veterinary-review"
    ) {
      process.stderr.write(
        `[CẢNH BÁO] ${slug}: frontmatter ghi reviewStatus="${frontmatterStatus}" nhưng tài liệu mới luôn vào "pending-veterinary-review". Bỏ qua giá trị frontmatter.\n`,
      );
    }
    return { needsEmbed: true, reviewStatus, reason: "Tài liệu mới" };
  }

  // So sánh nội dung
  const existingContents = existingDoc.chunks.map((c) => c.content);
  const contentChanged =
    existingContents.length !== newChunkContents.length ||
    existingContents.some((c, i) => c !== newChunkContents[i]);

  if (contentChanged) {
    if (
      frontmatterStatus &&
      frontmatterStatus !== "pending-veterinary-review"
    ) {
      process.stderr.write(
        `[CẢNH BÁO] ${slug}: frontmatter ghi reviewStatus="${frontmatterStatus}" nhưng nội dung đã đổi → luôn vào "pending-veterinary-review". Bỏ qua giá trị frontmatter.\n`,
      );
    }
    return {
      needsEmbed: true,
      reviewStatus: "pending-veterinary-review",
      reason: "Nội dung thay đổi",
    };
  }

  // Nội dung không đổi
  if (!force) {
    return {
      needsEmbed: false,
      reviewStatus: existingDoc.reviewStatus,
      reason: "Bỏ qua (không đổi)",
    };
  }

  // --force: vẫn giữ trạng thái duyệt khi nội dung không đổi
  return {
    needsEmbed: true,
    reviewStatus: existingDoc.reviewStatus,
    reason: "Bắt buộc re-embed (--force, nội dung không đổi)",
  };
}

function loadDocs() {
  return fs
    .readdirSync(KB_DIR)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((file) => {
      const slug = path.basename(file, ".md");
      if (slug.length > SLUG_MAX || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
        throw new Error(
          `${file}: tên file tạo slug "${slug}" không hợp lệ hoặc quá ${SLUG_MAX} ký tự.`,
        );
      }
      const { meta, body } = parseFrontmatter(
        fs.readFileSync(path.join(KB_DIR, file), "utf8"),
      );
      if (!meta.title)
        throw new Error(`${file}: thiếu "title" trong frontmatter`);
      const frontmatterStatus =
        meta.reviewStatus || "pending-veterinary-review";
      if (!REVIEW.includes(frontmatterStatus))
        throw new Error(
          `${file}: reviewStatus không hợp lệ (${frontmatterStatus})`,
        );
      const chunks = splitMarkdown(body, 800);
      return { slug, title: meta.title, frontmatterStatus, chunks };
    });
}

async function main() {
  const dry = process.argv.includes("--dry-run");
  const force = process.argv.includes("--force");
  const docs = loadDocs();

  if (dry) {
    for (const d of docs) {
      console.log(
        `${d.slug}: "${d.title}" [${d.frontmatterStatus}] -> ${d.chunks.length} chunk(s), max ${Math.max(...d.chunks.map((c) => c.length))} ký tự`,
      );
    }
    console.log(
      `Dry run xong: ${docs.length} tài liệu, ${docs.reduce((n, d) => n + d.chunks.length, 0)} chunk. Chưa gọi Gemini, chưa ghi DB.`,
    );
    return;
  }

  const config = loadConfig();
  if (!config.gemini.apiKey) throw new Error("Thiếu GEMINI_API_KEY.");
  const { createSqlModels } = require("../src/models");
  const { createGeminiClient } = require("../src/services/gemini-client");
  const ai = createGeminiClient(config.gemini);
  const { models, pool } = await createSqlModels(config.db);

  const stats = { inserted: 0, updated: 0, unchanged: 0, skipped: 0 };

  try {
    for (const d of docs) {
      // Kiểm tra trước khi embed
      const existingDoc = await models.knowledge.findDoc(d.slug);
      const { needsEmbed, reviewStatus, reason } = decideIngest({
        slug: d.slug,
        frontmatterStatus: d.frontmatterStatus,
        newChunkContents: d.chunks,
        existingDoc,
        force,
      });

      if (!needsEmbed) {
        console.log(`${d.slug}: ${reason}`);
        stats.skipped++;
        continue;
      }

      const rows = [];
      for (let i = 0; i < d.chunks.length; i++) {
        rows.push({
          chunkIndex: i,
          content: d.chunks[i],
          embedding: await ai.embed(d.chunks[i], "RETRIEVAL_DOCUMENT"),
        });
      }
      const { outcome } = await models.knowledge.replaceDoc(
        { docSlug: d.slug, docTitle: d.title, reviewStatus },
        rows,
      );
      console.log(`${d.slug}: ${reason} → ${outcome} (${rows.length} chunk)`);
      if (outcome === "inserted") stats.inserted++;
      else if (outcome === "updated") stats.updated++;
      else stats.unchanged++;
    }
  } finally {
    await pool.close();
  }

  console.log(
    `\nTóm tắt: inserted=${stats.inserted}, updated=${stats.updated}, unchanged=${stats.unchanged}, skipped=${stats.skipped}`,
  );
}

if (require.main === module) {
  main().catch((e) => {
    console.error("Ingest lỗi:", e.message);
    process.exit(1);
  });
}

// Export hàm thuần để test không cần Gemini
module.exports = { decideIngest };
