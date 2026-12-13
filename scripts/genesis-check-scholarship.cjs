// Run from the generated Playbook checkout. No live account or remote requests.
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const assert = require("node:assert/strict");
const app = createRequire(resolve("package.json"));
const { chromium } = app("playwright");
const esbuild = app("esbuild");

async function main() {
  const bundle = await esbuild.build({
    stdin: {loader:"tsx", resolveDir:process.cwd(), contents:`
      import {createRoot} from "react-dom/client";
      import {ScholarshipCheck,useScholarshipChecks} from "./app/scholarships/ScholarshipCheck";
      function Example() {
        const check=useScholarshipChecks();
        return <ScholarshipCheck title="Sample Arts Scholarship" criteria={["Grade 12","State resident"]}
          topics={["Arts"]} query="arts" {...check("sample")}/>;
      }
      createRoot(document.getElementById("root")).render(<Example/>);
    `},
    jsx:"automatic", bundle:true, write:false
  });
  const browser = await chromium.launch(process.env.CHROME_BIN
    ? { executablePath:process.env.CHROME_BIN } : { channel:"chrome" });
  try {
    for (const width of [390,1280]) {
      const page = await browser.newPage({viewport:{width,height:950}});
      page.setDefaultTimeout(7000);
      let requests = 0;
      await page.route("**/*", route => { requests++; return route.abort(); });
      await page.setContent('<style>body{font-family:system-ui;max-width:410px;margin:24px}</style><div id="root"></div>');
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const region = page.getByRole("region",{name:"Eligibility for Sample Arts Scholarship"});
      await region.getByLabel("Grade 12").selectOption("yes");
      await region.getByLabel("State resident").selectOption("no");
      await region.getByText(/1 possible gap/).waitFor();
      const box = await region.boundingBox();
      assert(box && box.x >= 0 && box.x + box.width <= width + 1);
      assert(await region.evaluate(node=>node.scrollWidth <= node.clientWidth + 1));
      await region.getByRole("button",{name:"Reset answers"}).click();
      await region.getByText(/2 to check/).waitFor();
      assert.equal(requests,0);
      console.log(width+"px component passed: possible gap, reset, no overflow or requests");
      await page.close();
    }
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error); process.exitCode=1;});
