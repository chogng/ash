#!/usr/bin/env python3
"""Science local MCP server. All computations run offline."""

import json
import platform
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from html import escape
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import analysis
from analysis import fmt
from protocol import serve, tool

SOURCE = {"type": "string", "minLength": 1, "maxLength": 4096,
          "description": "Absolute path of the user-selected UTF-8 CSV or TSV on the tool host."}
COLUMN = {"type": "string", "minLength": 1, "maxLength": 100}
DIGEST = {"type": "string", "pattern": "^[0-9a-f]{64}$", "maxLength": 64}
LANGUAGE = {"type": "string", "enum": ["en", "zh-CN"], "maxLength": 5, "default": "en"}
TOOLS = [
    tool("inspect_dataset", "Read column names, numeric, blank and other counts and SHA-256. No row samples.",
         {"path": SOURCE}, ["path"]),
    tool("verify_report", "Recompute results from the original dataset and compare with "
         "run.json and the SVG or 3D HTML. Reads data only, never runs saved code.",
         {"path": SOURCE, "folder": {"type": "string", "maxLength": 4096,
                                     "description": "Absolute path of the report directory."}},
         ["path", "folder"]),
    tool("create_3d_plot", "Plot three numeric columns in an offline interactive 3D scatter plot. "
         "Creates a new report folder beside the source. The HTML embeds up to 2,000 measured triples.",
         {"path": SOURCE, "expected_sha256": DIGEST, "x": COLUMN, "y": COLUMN, "z": COLUMN, "language": LANGUAGE},
         ["path", "expected_sha256", "x", "y", "z"], writes=True),
    tool("create_report", "Analyze one measurement y. Omit x and group for a histogram. Supply x for "
         "a scatter plot and Pearson correlation, or group for a mean and range plot. Creates a new "
         "report directory beside the source. Returns statistics, group labels and output paths.",
         {"path": SOURCE, "expected_sha256": DIGEST,
          "y": COLUMN, "x": COLUMN, "group": COLUMN,
          "language": LANGUAGE}, ["path", "expected_sha256", "y"], writes=True),
]

STYLE = """
*{box-sizing:border-box}
body{margin:0;background:#f5f6f3;color:#1b3437;font:15px/1.55 system-ui,sans-serif}
main{max-width:940px;padding:clamp(16px,5vw,56px);margin:auto;overflow-wrap:anywhere}
header{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;color:#496260}
strong{letter-spacing:.09em;color:#08665e}
h1{font:normal clamp(28px,5vw,44px)/1.15 Georgia,serif;margin:36px 0 12px}
h2{font-size:18px;margin:30px 0 12px}
p,figcaption{color:#47615f}
figure{margin:24px 0 0;background:white;border:1px solid #dde4df;border-radius:12px;padding:12px}
svg{display:block;width:100%}
figcaption{font-size:14px;text-align:center;padding:8px}
section{overflow:auto}
table{border-collapse:collapse;min-width:100%;font-variant-numeric:tabular-nums}
th,td{padding:10px 8px;border-bottom:1px solid #d4ded9;text-align:right;white-space:nowrap}
th:first-child{text-align:left;white-space:normal;min-width:100px}
a{color:#08665e;text-underline-offset:3px}
code{font-size:13px}
@media screen and (max-width:700px){
thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
tbody,tr,th,td{display:block}
tr{margin-bottom:14px}
td{display:flex;justify-content:space-between;padding:4px 8px}
td:before{content:attr(data-label);color:#496260}
figure{padding:6px}
svg text{font-size:18px}
}
@media print{body{background:white}main{padding:0}figure,tr{break-inside:avoid}}
"""


METRICS = {"n": "Count", "mean": "Mean", "median": "Median",
           "sample_sd": "Sample SD", "min": "Min", "max": "Max"}


def report(manifest, svg):
    result = manifest["result"]
    params = result["parameters"]
    y, x, group = params["y"], params["x"], params["group"]
    language = params["language"]
    zh = language == "zh-CN"
    metrics = dict(zip(METRICS, ("数量", "均值", "中位数", "样本标准差", "最小值", "最大值"))) if zh else METRICS
    rows = [(y, result["y"])]
    if x:
        title = f"{y} 与 {x}" if zh else f"{y} vs {x}"
        rows.append((x, result["x"]))
        r = result["pearson_r"]
        note = "Pearson r is undefined for constant values." if r is None else f"Pearson r = {fmt(r)}."
        if zh:
            note = "存在常数列，无法计算皮尔逊相关系数。" if r is None else f"皮尔逊相关系数 r = {fmt(r)}"
        if result["plotted"] < result["y"]["n"] and zh:
            note += f'。图中按文件顺序等间隔选取 {result["plotted"]} 对观测值，统计使用全部有效配对。'
        elif result["plotted"] < result["y"]["n"]:
            note += f' Showing {result["plotted"]} evenly spaced observations in file order. Statistics use all complete pairs.'
    elif group:
        title = f"按 {group} 分组的 {y}" if zh else f"{y} by {group}"
        rows = [("总体" if zh else "Overall", result["y"]), *result["groups"].items()]
        note = "Dots show group means. Lines span the observed minimum and maximum."
        if zh:
            note = "圆点表示各组均值，线段两端表示最小值和最大值。"
    else:
        title = f"Distribution of {y}"
        note = "Bars show observation counts in equal-width intervals. The last interval includes the maximum."
        if zh:
            title, note = f"{y} 的分布", "柱高表示各区间的观测数。各区间左闭右开，最后一个区间包含最大值。"
    table = []
    for name, stats in rows:
        cells = "".join(f'<td data-label="{label}">{fmt(stats[k])}</td>' for k, label in metrics.items())
        table.append(f'<tr><th scope="row">{escape(name)}</th>{cells}</tr>')
    missing, invalid = result["excluded"]["blank"], result["excluded"]["non_numeric_or_non_finite"]
    included, total = result["y"]["n"], result["source"]["rows"]
    if zh:
        counts = f"共 {total:,} 条观测，纳入 {included:,} 条"
        exclusions = (f"所选列有空值，排除 {missing:,} 条。其余观测中有 {invalid:,} 条包含非数值或非有限值，已排除。"
                      "破折号表示该统计量无定义。")
        instructions = "在报告目录中运行以下命令，替换为原始数据路径。脚本会核对文件摘要、重算统计量并比对图表。"
        links = ["矢量图", "运行记录", "分析代码"]
    else:
        counts = f"{included:,} of {total:,} observations included"
        exclusions = (f"Rows excluded for blank fields: {missing:,}. Further rows excluded for nonnumeric or "
                      f"nonfinite measurements: {invalid:,}. Only selected columns affect inclusion. "
                      "A dash means the statistic is undefined.")
        instructions = ("From the report folder, run the following command with the original dataset. "
                        "The script checks the input digest, recalculates the statistics and compares the figure.")
        links = ["Vector figure", "Run record", "Analysis code"]
    return f"""<!doctype html><html lang="{language}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>{escape(title)}</title><style>{STYLE}</style><main>
<header><strong>ASH SCIENCE</strong><time>{manifest['created_utc']}</time></header>
<h1>{escape(title)}</h1>
<p>{escape(manifest['filename'])} · {counts}</p>
<figure>{svg}<figcaption>{note}</figcaption></figure>
<h2>{'统计摘要' if zh else 'Summary'}</h2><section><table><thead><tr><th>{escape(group or ("指标" if zh else "Measurement"))}</th>
{''.join(f"<th>{label}</th>" for label in metrics.values())}
</tr></thead><tbody>{''.join(table)}</tbody></table></section>
<p>{exclusions}</p>
<h2>{'复现结果' if zh else 'Reproduce this result'}</h2>
<p>Python {manifest['python']} · {'标准库 · 输入文件' if zh else 'Standard library · Input'} SHA-256<br>
<code>{result['source']['sha256']}</code></p>
<p>{instructions}<br><code>python3 -I analysis.py "/path/to/original-file"</code></p>
<a href="figure.svg">{links[0]}</a> · <a href="run.json">{links[1]}</a> · <a href="analysis.py">{links[2]}</a>
</main></html>"""


def invoke(name, args):
    path = Path(args["path"])
    if name == "inspect_dataset":
        return analysis.inspect(analysis.dataset(path))
    if name == "verify_report":
        return analysis.verify(path, Path(args["folder"]))
    data = analysis.dataset(path, args["expected_sha256"])
    language = args.get("language", "en")
    if name == "create_3d_plot":
        result, html = analysis.scatter_3d(data, args["x"], args["y"], args["z"], language)
    else:
        result, svg = analysis.analyze(data, args["y"], args.get("x"), args.get("group"), language)
    manifest = {
        "version": 1, "filename": path.name, "python": platform.python_version(),
        "created_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "result": result,
    }
    files = {"run.json": json.dumps(manifest, indent=2, allow_nan=False).encode(),
             "analysis.py": Path(analysis.__file__).read_bytes()}
    if name == "create_3d_plot":
        files["report.html"] = html.encode()
    else:
        files["figure.svg"] = svg.encode()
        files["report.html"] = report(manifest, svg).encode()
    folder = Path(tempfile.mkdtemp(prefix="science-", dir=path.parent))
    try:
        for filename, content in files.items():
            with (folder / filename).open("xb") as target:
                target.write(content)
    except OSError:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return {**result, "files": {key: str(folder / key) for key in files}}


if __name__ == "__main__":
    serve("science", TOOLS, invoke)
