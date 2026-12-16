import { basename } from "node:path";
import { build } from "esbuild";
import { bundleOptions } from "../bundle-options.mjs";

// 与测试使用同一组选项，仅分析内存产物，不触碰订阅和 dist。
const { metafile } = await build({ ...bundleOptions, write: false, metafile: true });
for (const [path, output] of Object.entries(metafile.outputs)) {
	console.log(basename(path), output.bytes, "B");
	const largest = Object.entries(output.inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput).slice(0, 6);
	for (const [name, input] of largest) console.log(" ", name, input.bytesInOutput, "B");
}
