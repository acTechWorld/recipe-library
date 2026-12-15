import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { createReadStream, existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    {
      name: "sunday-android-apk-download",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (!request.url?.split("?")[0].endsWith("/sunday-recipe-library.apk")) {
            next();
            return;
          }
          const apkPath = resolve("public/sunday-recipe-library.apk");
          if (!existsSync(apkPath)) { next(); return; }
          response.statusCode = 200;
          response.setHeader("Content-Type", "application/vnd.android.package-archive");
          response.setHeader("Content-Disposition", 'attachment; filename="sunday-recipe-library.apk"');
          response.setHeader("Content-Length", statSync(apkPath).size);
          if (request.method === "HEAD") response.end();
          else createReadStream(apkPath).pipe(response);
        });
      },
      configurePreviewServer(server) {
        server.middlewares.use((request, response, next) => {
          if (!request.url?.split("?")[0].endsWith("/sunday-recipe-library.apk")) {
            next();
            return;
          }
          const apkPath = resolve("dist/sunday-recipe-library.apk");
          if (!existsSync(apkPath)) { next(); return; }
          response.statusCode = 200;
          response.setHeader("Content-Type", "application/vnd.android.package-archive");
          response.setHeader("Content-Disposition", 'attachment; filename="sunday-recipe-library.apk"');
          response.setHeader("Content-Length", statSync(apkPath).size);
          if (request.method === "HEAD") response.end();
          else createReadStream(apkPath).pipe(response);
        });
      },
    },
  ],
  server: {
    allowedHosts: ["mac-mini-de-antoine.tail6086c9.ts.net"],
  },
});
