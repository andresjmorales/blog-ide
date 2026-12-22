import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { PRODUCT_NAME, PRODUCT_TAGLINE } from "@/lib/brand";

export const alt = `${PRODUCT_NAME}: ${PRODUCT_TAGLINE}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Link card for the landing page and anything without its own image. */
export default async function OpenGraphImage() {
  const logo = await readFile(
    join(process.cwd(), "public/icons/blogide-logo.png"),
    "base64"
  );
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "0 96px",
          background: "#faf9f6",
          color: "#1c1b16",
          borderBottom: "16px solid #2f6b4f",
        }}
      >
        <img
          src={`data:image/png;base64,${logo}`}
          alt=""
          width={120}
          height={120}
        />
        <div style={{ fontSize: 96, fontWeight: 700, marginTop: 36 }}>
          {PRODUCT_NAME}
        </div>
        <div style={{ fontSize: 40, lineHeight: 1.4, color: "#6f6b60", marginTop: 12 }}>
          {PRODUCT_TAGLINE}
        </div>
      </div>
    ),
    size
  );
}
