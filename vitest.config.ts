import { defineConfig } from "vitest/config";

export default defineConfig({

    test: {

        globals: true,

        environment: "node",

        exclude: [

            "**/node_modules/**",

            "dist/**",

            "packages/ai/test/**",

            // These use node:test and run via test:genesis in npm run test:run.
            "scripts/genesis-local/*.test.mjs"

        ]

    }

});
