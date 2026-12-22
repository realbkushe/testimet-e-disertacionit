import argparse
import csv
import json
import statistics
from collections import defaultdict
from pathlib import Path

TARGETS = {
    "al-delivery": "AL-Delivery",
    "beetraceability": "BeeTraceability",
    "e-prescription": "Receta elektronike",
}
SCENARIOS = dict(zip(TARGETS, ("AD", "BT", "RE")))
PROFILES = ("write", "read", "mixed")
COLORS = ("#7FA5BA", "#8FB58A", "#9B8FBA")
EDGE = "#49647A"
METRICS = tuple(f"R{i}" for i in range(1, 8))
VARIABLES = ("throughputOpsPerSecond", "medianLatencyMs", "p95LatencyMs", "p99LatencyMs", "r7Percent")


def write_csv(path, fields, rows):
    with path.open("w", newline="", encoding="utf-8-sig") as output:
        writer = csv.DictWriter(output, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def load(path):
    with path.open(newline="", encoding="utf-8-sig") as report:
        rows = list(csv.DictReader(report))
    if not rows:
        raise ValueError("Skedari serite.csv nuk ka rezultate.")
    seen = set()
    for row in rows:
        for col in ("concurrency", "repetition", "planned", "valid", "errors"):
            row[col] = int(row[col])
        key = tuple(row[field] for field in ("target", "profile", "concurrency", "repetition"))
        if key in seen:
            raise ValueError(f"Përsëritje e dyfishuar: {key}")
        seen.add(key)
        if row["valid"] + row["errors"] != row["planned"]:
            raise ValueError(f"Numërues të papajtueshëm: {row['runId']}")
    if len({row["environment"] for row in rows}) != 1:
        raise ValueError("Përdorni një skedar nga i njëjti mjedis prove.")
    return rows


def summarize(rows):
    grouped, scenario = defaultdict(list), defaultdict(list)
    checks = {metric: [0, 0] for metric in METRICS[:6]}
    for row in rows:
        grouped[row["target"], row["profile"], row["concurrency"]].append(row)
        for name, values in json.loads(row["scenarioMetricsJson"]).items():
            for metric, item in values.items():
                if isinstance(item["percent"], (int, float)):
                    scenario[row["target"], name, metric].append(item["percent"])
        for metric, counts in checks.items():
            prefix = metric.lower()
            counts[0] += int(row[prefix + "Passed"] or 0)
            counts[1] += int(row[prefix + "Total"] or 0)

    series = {}
    for key, group in grouped.items():
        result = {
            "serite": len(group), "planifikuara": sum(r["planned"] for r in group),
            "vlefshme": sum(r["valid"] for r in group), "pavlefshme": sum(r["errors"] for r in group),
        }
        result["pavlefshme_pct"] = 100 * result["pavlefshme"] / result["planifikuara"]
        for field in VARIABLES:
            values = [float(row[field]) for row in group]
            result[field] = statistics.mean(values)
            result[field + "_sd"] = statistics.stdev(values) if len(values) >= 2 else None
        series[key] = result
    return series, scenario, checks


def figure_caption(value):
    return f"{value:.1f}".replace(".", ",")


def tables(output, rows, series, scenario, checks):
    levels = sorted({row["concurrency"] for row in rows})
    labels = [f"C{c}" for c in levels]
    series_fields = ("target", "profile", "concurrency", "serite", "planifikuara", "vlefshme", "pavlefshme", "pavlefshme_pct")
    write_csv(output / "grupet.csv", (*series_fields, *(field for k in VARIABLES for field in (k, k + "_sd"))),
        [dict(target=t, profile=p, concurrency=c, **data) for (t, p, c), data in sorted(series.items())])
    named = [(target, profile) for target in TARGETS for profile in PROFILES
             if any((target, profile, c) in series for c in levels)]
    for number, metric in [("5_4", "throughputOpsPerSecond"), ("5_8", "pavlefshme")]:
        def cell(t, p, c):
            item = series.get((t, p, c))
            if not item:
                return ""
            if number == "5_8":
                return f"{item[metric]} ({item['pavlefshme_pct']:.1f}%)"
            return round(item[metric], 3)
        write_csv(output / f"tabela_{number}.csv", ("prototipi", "profili", *labels), [
            dict(prototipi=TARGETS[t], profili=p.upper(),
                 **{label: cell(t, p, c) for label, c in zip(labels, levels)})
            for t, p in named])
    corners = [levels[0]] if len(levels) == 1 else [levels[0], levels[-1]]
    latency = [(f"{label} C{c}", field, c) for label, field in
               (("Mediana", "medianLatencyMs"), ("P95", "p95LatencyMs")) for c in corners]
    write_csv(output / "tabela_5_5.csv", ("prototipi", "profili", *(a for a, _, _ in latency)), [
        dict(prototipi=TARGETS[t], profili=p.upper(),
             **{a: series.get((t, p, c), {}).get(field, "") for a, field, c in latency}) for t, p in named])
    names = [(t, f"SD-{prefix}-{i:02}") for t, prefix in SCENARIOS.items() for i in (1, 2, 3)]
    names = [(t, name) for t, name in names if any((t, name, r) in scenario for r in METRICS)]
    write_csv(output / "tabela_5_3.csv", ("prototipi", "skenari", *METRICS), [
        dict(prototipi=TARGETS[t], skenari=name,
             **{r: statistics.mean(scenario[t, name, r]) if (t, name, r) in scenario else "NZ" for r in METRICS})
        for t, name in names])
    write_csv(output / "baza_e_tabeles_5_3.csv", ("prototipi", "skenari", "treguesi", "serite"), [
        dict(prototipi=TARGETS[t], skenari=name, treguesi=r, serite=len(scenario[t, name, r]))
        for t, name in names for r in METRICS])
    functional = [(metric, passed, total) for metric, (passed, total) in checks.items()]
    functional.append(("Gjithsej", sum(r[1] for r in functional), sum(r[2] for r in functional)))
    write_csv(output / "tabela_5_7.csv", ("treguesi", "kontrolle", "te_permbushura", "perqindja", "te_papermbushura"), [
        dict(treguesi=metric, kontrolle=total, te_permbushura=passed,
             perqindja=100 * passed / total if total else "NZ", te_papermbushura=total-passed)
        for metric, passed, total in functional])
    return levels


def save(figure, directory, name):
    for extension in ("png", "svg"):
        figure.savefig(directory / f"{name}.{extension}", dpi=300, bbox_inches="tight", facecolor="white")


def plots(directory, rows, series, scenario, levels):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import Patch
    plt.rcParams.update({"font.family": "DejaVu Sans", "axes.axisbelow": True, "font.size": 9})

    fig, axes = plt.subplots(1, 3, figsize=(14.8, 4.6), layout="constrained")
    for ax, (t, label) in zip(axes, TARGETS.items()):
        for j, (profile, color) in enumerate(zip(PROFILES, COLORS)):
            plotted = [(i, series[t, profile, c]) for i, c in enumerate(levels) if (t, profile, c) in series]
            if not plotted:
                continue
            x = [i + (j-1)*.24 for i, _ in plotted]
            ax.bar(x, [g["throughputOpsPerSecond"] for _, g in plotted], width=.235, color=color,
                   edgecolor=EDGE, linewidth=.7, label=profile.upper())
            errorbars(ax, x, [g for _, g in plotted], "throughputOpsPerSecond", EDGE)
        ax.set(title=label, xlabel="Kërkesa të njëkohshme", ylabel="Operacione të vlefshme/s")
        ax.title.set_fontweight("bold")
        ax.set_xticks(range(len(levels)), levels)
        ax.set_ylim(bottom=0)
        grid(ax, "y")
        legend(ax)
    save(fig, directory, "figura_5_4_throughput")
    plt.close(fig)

    fig, axes = plt.subplots(1, 3, figsize=(16.1, 5.6), layout="constrained")
    for ax, (t, label) in zip(axes, TARGETS.items()):
        for profile, color in zip(PROFILES, COLORS):
            keys = [c for c in levels if (t, profile, c) in series]
            group = [series[t, profile, c] for c in keys]
            if not group:
                continue
            for field, title, marker, face in [
                ("medianLatencyMs", "medianë", "o", color), ("p95LatencyMs", "P95", "D", "white")
            ]:
                ax.plot(keys, [g[field] for g in group], ":", color=color, lw=.9, marker=marker,
                        markerfacecolor=face, markersize=4.5, label=profile.upper() + " – " + title)
                errorbars(ax, keys, group, field, color)
        ax.set(title=label, xlabel="Kërkesa të njëkohshme", ylabel="Vonesa (ms)")
        ax.title.set_fontweight("bold")
        ax.set_xticks(levels)
        grid(ax, "both")
        legend(ax)
    save(fig, directory, "figura_5_5_vonesa")
    plt.close(fig)

    measured = [v for points in scenario.values() for v in points]
    bottom = 88 if measured and min(measured) >= 88 else 0
    fig, axes = plt.subplots(1, 3, figsize=(16.4, 7.2), layout="constrained", sharex=True)
    for ax, (t, label) in zip(axes, TARGETS.items()):
        prefix = SCENARIOS[t]
        entries = [f"SD-{prefix}-{i:02}" for i in (1, 2, 3)]
        for j, (entry, color) in enumerate(zip(entries, COLORS)):
            observed = any((t, entry, metric) in scenario for metric in METRICS)
            for i, metric in enumerate(METRICS):
                y = i + (j-1)*.22
                values = scenario.get((t, entry, metric))
                if values:
                    value = statistics.mean(values)
                    ax.barh(y, value-bottom, left=bottom, color=color, height=.2, edgecolor=EDGE, linewidth=.8)
                    ax.text(value+.12, y, figure_caption(value), va="center", fontsize=8)
                else:
                    ax.text(bottom+.17, y, "NZ" if observed else "—", va="center", fontsize=8)
        ax.set_title("Prototipi i recetës elektronike" if t == "e-prescription" else "Prototipi " + label,
                     fontweight="bold", fontsize=12, pad=14)
        ax.set(xlabel="Përmbushja (%)", xlim=(bottom, 101.6))
        ax.set_yticks(range(7), METRICS)
        ax.invert_yaxis()
        grid(ax, "x")
        for spine in ("top", "right"):
            ax.spines[spine].set_visible(False)
        ax.legend(handles=[Patch(facecolor=c, edgecolor=EDGE, label=s) for c, s in zip(COLORS, entries)],
                  loc="upper center", bbox_to_anchor=(.5, -.115), ncol=3, frameon=False, fontsize=8)
    axes[0].set_ylabel("Treguesi")
    save(fig, directory, "figura_5_2_R1_R7")
    plt.close(fig)

    procedure(plt, directory)
    for suffix, target in zip("abc", TARGETS):
        match = next((row for row in rows if row["target"] == target and row["profile"] == "write"
                      and row["concurrency"] == 25 and row["repetition"] == 1), None)
        if match:
            report(plt, directory, suffix, match)


def errorbars(ax, x, group, field, color):
    items = [(pos, g[field], g[field + "_sd"]) for pos, g in zip(x, group) if g[field + "_sd"] is not None]
    if items:
        pos, mean, sd = zip(*items)
        ax.errorbar(pos, mean, yerr=sd, fmt="none", color=color, linewidth=.7, capsize=2.5)


def legend(ax):
    if ax.get_legend_handles_labels()[0]:
        ax.legend(loc="upper left", fontsize=7, facecolor="white", framealpha=.95)
    else:
        ax.text(.5, .5, "Pa matje në këtë ekzekutim", ha="center", transform=ax.transAxes)


def grid(axis, which):
    axis.grid(axis=which, color="#DADDE1", linestyle="--", linewidth=.6)


def procedure(plt, directory):
    from matplotlib.patches import FancyBboxPatch
    fig, ax = plt.subplots(figsize=(13.5, 5.6))
    ax.set(xlim=(0, 1), ylim=(0, 1))
    ax.axis("off")
    boxes = [
        (.015, .72, .22, "Prototipet dhe skenarët SD", "AL-Delivery · BeeTraceability\nReceta elektronike"),
        (.265, .72, .22, "Rastet e testimit", "Parakushtet, aktori dhe veprimi\nRezultati i pritshëm"),
        (.515, .72, .22, "Profilet dhe ngarkesa", "WRITE · READ · MIXED\n1, 5, 10 ose 25 kërkesa aktive"),
        (.765, .72, .22, "Ekzekutimi i benchmark-ut", "100 operacione paraprake\n1000 të matura · 5 përsëritje"),
        (.05, .40, .42, "Regjistri i operacioneve", "JSONL me një rresht për çdo operacion\nSHA-256 për kontrollin e skedarit"),
        (.53, .40, .42, "Përmbledhja e benchmark-ut", "CSV për çdo seri dhe grup\nManifest JSON me konfigurimin"),
        (.13, .10, .74, "Interpretimi i rezultateve", "R1–R6: kontrollet funksionale · R7: vlefshmëria teknike\nThroughput-i, mediana, P95 dhe P99"),
    ]
    for x, y, width, title, body in boxes:
        ax.add_patch(FancyBboxPatch((x, y), width, .16, boxstyle="round,pad=.006,rounding_size=.011",
                                    edgecolor="#72818E", facecolor="white", linewidth=.9, zorder=3))
        ax.text(x+.013, y+.116, title, fontsize=10, weight="bold", zorder=4)
        ax.text(x+.013, y+.061, body, fontsize=9, va="center", linespacing=1.3, zorder=4)
    for x in (.235, .485, .735):
        ax.annotate("", (x+.029,.80), (x,.80), arrowprops={"arrowstyle":"->","color":EDGE})
    for x in (.26,.74):
        ax.plot([.875,.875,x],[.72,.635,.635], color=EDGE, lw=.8)
        ax.annotate("", (x,.57), (x,.635), arrowprops={"arrowstyle":"->","color":EDGE})
        ax.plot([x,x,.5],[.40,.325,.325], color=EDGE, lw=.8)
    ax.annotate("", (.5,.27), (.5,.325), arrowprops={"arrowstyle":"->","color":EDGE})
    save(fig, directory, "figura_5_1_procedura")
    plt.close(fig)


def report(plt, directory, suffix, row):
    fig, ax = plt.subplots(figsize=(10, 5.6), facecolor="#231623")
    ax.axis("off")
    entries = [
        f"{TARGETS[row['target']]}  |  {row['runId']}",
        row["network"], "",
        f"Operacionet .................. {row['planned']}",
        f"Të vlefshme .................. {row['valid']}",
        f"Gabime teknike ............... {row['errors']}",
        f"R7 ........................... {float(row['r7Percent']):.2f}%",
        f"Throughput ................... {float(row['throughputOpsPerSecond']):.3f} op/s",
        f"Medianë ...................... {float(row['medianLatencyMs']):.3f} ms",
        f"P95 .......................... {float(row['p95LatencyMs']):.3f} ms",
        f"P99 .......................... {float(row['p99LatencyMs']):.3f} ms",
        f"CPU maksimumi ............... {float(row['peakCpuPercent']):.2f}%",
        f"Memoria maksimumi ........... {float(row['peakMemoryMb']):.2f} MiB",
        "",
        "SHA-256 " + row["sha256"],
    ]
    for i, entry in enumerate(entries):
        ax.text(.02, .96 - i*.061, entry, fontfamily="DejaVu Sans Mono", fontsize=9,
                color="#A9D1DC" if i in (0, len(entries)-1) else "#F4EAF3", transform=ax.transAxes)
    fig.text(.02, .025, "Raport grafik i gjeneruar nga seria e ekzekutuar", color="#F4EAF3", fontsize=8)
    for ext in ("png", "svg"):
        fig.savefig(directory / f"figura_5_3{suffix}_{row['target']}.{ext}", dpi=300, facecolor=fig.get_facecolor())
    plt.close(fig)


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("csv", type=Path)
    cli.add_argument("--tables-only", action="store_true")
    args = cli.parse_args()
    rows = load(args.csv)
    series, scenario, checks = summarize(rows)
    levels = tables(args.csv.parent, rows, series, scenario, checks)
    if not args.tables_only:
        directory = args.csv.parent.parent / "figurat"
        directory.mkdir(exist_ok=True)
        plots(directory, rows, series, scenario, levels)


if __name__ == "__main__":
    main()
