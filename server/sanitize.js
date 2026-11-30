const sanitizeHtml = require("sanitize-html");
const { MAX_CONTENT_BYTES } = require("./config");

// Allowlist: chỉ giữ p, br, strong, em, ul, ol, li, a (href http/https/mailto)
const OPTIONS = {
  allowedTags: ["p", "br", "strong", "em", "ul", "ol", "li", "a"],
  // rel/target do server GHI ĐÈ qua transformTags bên dưới (giá trị client gửi bị bỏ); phải có trong allowlist mới được giữ lại
  allowedAttributes: { a: ["href", "rel", "target"] },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  disallowedTagsMode: "discard", // bỏ thẻ lạ nhưng giữ text bên trong
  nonTextTags: ["script", "style", "textarea", "option", "noscript", "iframe"], // bỏ luôn nội dung
  transformTags: {
    a: sanitizeHtml.simpleTransform("a", {
      rel: "noopener noreferrer nofollow",
      target: "_blank",
    }),
  },
};

function plainText(html) {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;| /g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Validate + sanitize nội dung rich text.
 * @returns {{ok:true, html:string, text:string} | {ok:false, code:string, message:string}}
 */
function cleanContent(raw, { hasImage }) {
  if (raw === undefined || raw === null) raw = "";
  if (typeof raw !== "string") {
    return {
      ok: false,
      code: "INVALID_CONTENT",
      message: "Nội dung phải là chuỗi HTML.",
    };
  }
  // Chặn sớm payload khổng lồ trước khi tốn CPU sanitize
  if (Buffer.byteLength(raw, "utf8") > MAX_CONTENT_BYTES * 4) {
    return { ok: false, code: "TOO_LARGE", message: "Tin nhắn quá dài." };
  }
  const html = sanitizeHtml(raw, OPTIONS).trim();
  const text = plainText(html);

  if (!text && !hasImage) {
    return { ok: false, code: "EMPTY", message: "Tin nhắn trống." };
  }
  if (Buffer.byteLength(html, "utf8") > MAX_CONTENT_BYTES) {
    return {
      ok: false,
      code: "TOO_LARGE",
      message: `Tin nhắn vượt quá ${MAX_CONTENT_BYTES / 1024} KB.`,
    };
  }
  // Có ảnh mà không có chữ => lưu chuỗi rỗng, không lưu <p></p>
  return { ok: true, html: text ? html : "", text };
}

module.exports = { cleanContent, plainText };
