import type { MetadataRoute } from "next";

// Lets employees "install" the HRIS on their phone (PWA).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Surepay HRIS",
    short_name: "HRIS",
    description: "Surepay Technologies Inc. employee self-service",
    start_url: "/dashboard",
    display: "standalone",
    background_color: "#f7f8fa",
    theme_color: "#0B7A1A",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
