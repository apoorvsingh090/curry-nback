import { ImageResponse } from "next/og";

export const alt =
  "Curry Kitchen — gentle memory training for adults 65+, with a caregiver dashboard";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/**
 * Branded social-card image, generated at build time (no binary asset to
 * keep in sync). Families share this OG image on WhatsApp/iMessage/etc.
 */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: "#FFF6EC",
          color: "#431407",
          fontFamily: "sans-serif",
          padding: "60px",
          textAlign: "center",
        }}
      >
        <div style={{ fontSize: 110, lineHeight: 1 }}>🍛</div>
        <div style={{ fontSize: 72, fontWeight: 700, marginTop: 24 }}>
          Curry Kitchen
        </div>
        <div style={{ fontSize: 36, marginTop: 16, color: "#9A3412" }}>
          Gentle memory training for adults 65+
        </div>
        <div style={{ fontSize: 28, marginTop: 28, color: "#57534E" }}>
          One ingredient card at a time · Caregiver dashboard included
        </div>
      </div>
    ),
    size,
  );
}
