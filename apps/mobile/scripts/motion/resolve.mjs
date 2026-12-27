// The app's code imports without file endings, which Metro finds and Node doesn't.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(name, context, next) {
    if (name.startsWith(".") && context.parentURL?.startsWith("file:"))
      for (const end of [".ts", "/index.ts"]) {
        const url = new URL(name + end, context.parentURL);
        if (existsSync(fileURLToPath(url)))
          return {
            url: url.href,
            format: "module-typescript",
            shortCircuit: true,
          };
      }
    return next(name, context);
  },
});
