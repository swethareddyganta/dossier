import { ImageResponse } from "next/og";

export const alt = "Dossier: research with verified citations";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, background: "#fbfbf9", color: "#1b1d21", fontFamily: "serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <svg width="80" height="80" viewBox="0 0 64 64" fill="none" stroke="#0f6b5c" strokeWidth="4.5" strokeLinejoin="round" strokeLinecap="round">
            <path d="M12 18h14l5 5h21v24H12z" />
            <path d="M23 35l6 6 12-12" />
          </svg>
          <div style={{ fontSize: 40, fontWeight: 600, fontFamily: "sans-serif" }}>Dossier</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div style={{ fontSize: 54, fontWeight: 500, lineHeight: 1.15, maxWidth: 1000 }}>Research that shows its receipts: every claim re-checked against its source.</div>
          <div style={{ fontSize: 26, color: "#636b76", fontFamily: "sans-serif" }}>Planner · parallel researchers · citation auditors · writer · MCP server</div>
        </div>
      </div>
    ),
    size,
  );
}
