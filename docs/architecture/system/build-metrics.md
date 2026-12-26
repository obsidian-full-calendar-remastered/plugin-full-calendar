# Build Metrics & Bundle Sizes

This page tracks the uncompressed production bundle sizes of Full Calendar Remastered across `manifest-beta.json` versions, comparing the full community-release build (`pnpm prod`) against the self-built lean variant (`pnpm prod:lean`).

!!! info "Why uncompressed sizes only?"
    Obsidian loads plugin bundles directly as literal `main.js` and `styles.css` files without gzip/Brotli decompression support. Static JSON payloads such as English locale/NLP tables are already deflate-compressed inside the bundle at build time (see `esbuild.config.mjs`).

## Interactive Metrics Chart

<!-- BUILD_METRICS_CHART:START -->

<div id="fcr-metrics-chart-app"></div>
<script type="application/json" id="fcr-metrics-data">{"schemaVersion":1,"entries":{"0.13.8.13":{"date":"2026-12-26","builds":{"lean":{"mainJsBytes":1933509,"stylesCssBytes":185082,"totalBytes":2118591},"prod":{"mainJsBytes":2809925,"stylesCssBytes":185082,"totalBytes":2995007}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.16.2","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-23","pluginLoadMs":250.4,"calendarUiMs":164.2,"pluginLoadHeapDeltaKb":4431,"calendarUiHeapDeltaKb":1903.4,"gcExposed":true},"lean":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.16.2","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-23","pluginLoadMs":367.9,"calendarUiMs":185.5,"pluginLoadHeapDeltaKb":4366.7,"calendarUiHeapDeltaKb":1936,"gcExposed":true}}},"0.13.8.12":{"date":"2026-12-22","builds":{"lean":{"mainJsBytes":1815813,"stylesCssBytes":169372,"totalBytes":1985185},"prod":{"mainJsBytes":2711563,"stylesCssBytes":172401,"totalBytes":2883964}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-22","pluginLoadMs":118.2,"calendarUiMs":134,"pluginLoadHeapDeltaKb":4189.4,"calendarUiHeapDeltaKb":1310.6,"gcExposed":true},"lean":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-22","pluginLoadMs":463.9,"calendarUiMs":135.1,"pluginLoadHeapDeltaKb":4187.3,"calendarUiHeapDeltaKb":1418.9,"gcExposed":true}}},"0.13.8.11":{"date":"2026-12-18","builds":{"prod":{"mainJsBytes":2978152,"stylesCssBytes":175921,"totalBytes":3154073},"lean":{"mainJsBytes":2014196,"stylesCssBytes":175921,"totalBytes":2190117}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":219.5,"calendarUiMs":200.6,"pluginLoadHeapDeltaKb":4170.7,"calendarUiHeapDeltaKb":1831.9,"gcExposed":true},"lean":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":145.7,"calendarUiMs":186.6,"pluginLoadHeapDeltaKb":4184.2,"calendarUiHeapDeltaKb":1019.6,"gcExposed":true}}},"0.13.8.10":{"date":"2026-12-18","builds":{"prod":{"mainJsBytes":3126970,"stylesCssBytes":175921,"totalBytes":3302891},"lean":{"mainJsBytes":2105687,"stylesCssBytes":175921,"totalBytes":2281608}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1264.6,"calendarUiMs":425.3,"pluginLoadHeapDeltaKb":4994.2,"calendarUiHeapDeltaKb":1792.3,"gcExposed":true},"lean":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1394.7,"calendarUiMs":462.2,"pluginLoadHeapDeltaKb":4125,"calendarUiHeapDeltaKb":1593.6,"gcExposed":true}}},"0.13.8":{"date":"2026-12-04","builds":{"prod":{"mainJsBytes":4160714,"stylesCssBytes":191167,"totalBytes":4351881},"lean":{"mainJsBytes":2368137,"stylesCssBytes":191167,"totalBytes":2559304}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1452.5,"calendarUiMs":807.1,"pluginLoadHeapDeltaKb":5480.9,"calendarUiHeapDeltaKb":3026.6,"gcExposed":true},"lean":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1439.2,"calendarUiMs":823.9,"pluginLoadHeapDeltaKb":4946.6,"calendarUiHeapDeltaKb":3038.3,"gcExposed":true}}},"0.13.7":{"date":"2026-10-21","builds":{"prod":{"mainJsBytes":3582695,"stylesCssBytes":157647,"totalBytes":3740342},"lean":{"mainJsBytes":1790388,"stylesCssBytes":157647,"totalBytes":1948035}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1388.2,"calendarUiMs":752.6,"pluginLoadHeapDeltaKb":5171,"calendarUiHeapDeltaKb":3035.9,"gcExposed":true},"lean":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1419.5,"calendarUiMs":851.9,"pluginLoadHeapDeltaKb":5177.4,"calendarUiHeapDeltaKb":3032.8,"gcExposed":true}}},"0.13.6":{"date":"2026-09-07","builds":{"prod":{"mainJsBytes":3416202,"stylesCssBytes":131268,"totalBytes":3547470},"lean":{"mainJsBytes":1656427,"stylesCssBytes":131268,"totalBytes":1787695}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":5128.2,"calendarUiMs":2791,"pluginLoadHeapDeltaKb":5747.1,"calendarUiHeapDeltaKb":2763.9,"gcExposed":true},"lean":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":6283.6,"calendarUiMs":3086.3,"pluginLoadHeapDeltaKb":5844.5,"calendarUiHeapDeltaKb":2770.3,"gcExposed":true}}},"0.13.5":{"date":"2026-07-21","builds":{"prod":{"mainJsBytes":3320425,"stylesCssBytes":126809,"totalBytes":3447234},"lean":{"mainJsBytes":1560709,"stylesCssBytes":126809,"totalBytes":1687518}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":5516.9,"calendarUiMs":2105.2,"pluginLoadHeapDeltaKb":4368.9,"calendarUiHeapDeltaKb":2148.6,"gcExposed":true},"lean":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":6037.2,"calendarUiMs":2219.9,"pluginLoadHeapDeltaKb":6239.3,"calendarUiHeapDeltaKb":2125.4,"gcExposed":true}}},"0.13.4":{"date":"2026-06-21","builds":{"prod":{"mainJsBytes":7615396,"stylesCssBytes":185515,"totalBytes":7800911},"lean":{"mainJsBytes":1500631,"stylesCssBytes":120076,"totalBytes":1620707}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":4743.1,"calendarUiMs":1772,"pluginLoadHeapDeltaKb":6425.8,"calendarUiHeapDeltaKb":2173.2,"gcExposed":true},"lean":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":5537,"calendarUiMs":2138.9,"pluginLoadHeapDeltaKb":6265.6,"calendarUiHeapDeltaKb":2145.9,"gcExposed":true}}},"0.13.2":{"date":"2026-05-22","builds":{"prod":{"mainJsBytes":2574723,"stylesCssBytes":145783,"totalBytes":2720506}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":3016.3,"calendarUiMs":1784.8,"pluginLoadHeapDeltaKb":6928.3,"calendarUiHeapDeltaKb":2039.9,"gcExposed":true}}},"0.13.1":{"date":"2026-05-15","builds":{"prod":{"mainJsBytes":2514883,"stylesCssBytes":145029,"totalBytes":2659912}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":3097.4,"calendarUiMs":1834.9,"pluginLoadHeapDeltaKb":5556.9,"calendarUiHeapDeltaKb":2359.9,"gcExposed":true}}},"0.13.0":{"date":"2026-05-13","builds":{"prod":{"mainJsBytes":2515248,"stylesCssBytes":145884,"totalBytes":2661132}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":2943.7,"calendarUiMs":1813.8,"pluginLoadHeapDeltaKb":5577,"calendarUiHeapDeltaKb":2365,"gcExposed":true}}},"0.12.9":{"date":"2026-05-02","builds":{"prod":{"mainJsBytes":2387703,"stylesCssBytes":140744,"totalBytes":2528447}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":2949.7,"calendarUiMs":1811.5,"pluginLoadHeapDeltaKb":5389.4,"calendarUiHeapDeltaKb":2348.7,"gcExposed":true}}},"0.12.8":{"date":"2026-04-03","builds":{"prod":{"mainJsBytes":2587116,"stylesCssBytes":132100,"totalBytes":2719216}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":2155.6,"calendarUiMs":772.6,"pluginLoadHeapDeltaKb":4164.7,"calendarUiHeapDeltaKb":1864.7,"gcExposed":true}}},"0.12.7.1":{"date":"2026-02-28","builds":{"prod":{"mainJsBytes":2612166,"stylesCssBytes":131124,"totalBytes":2743290}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1607.2,"calendarUiMs":745,"pluginLoadHeapDeltaKb":3636.3,"calendarUiHeapDeltaKb":1868.7,"gcExposed":true}}},"0.12.7":{"date":"2026-02-28","builds":{"prod":{"mainJsBytes":2585673,"stylesCssBytes":131124,"totalBytes":2716797}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":5670.2,"calendarUiMs":854.9,"pluginLoadHeapDeltaKb":5540.6,"calendarUiHeapDeltaKb":1526.2,"gcExposed":true}}},"0.12.6.2":{"date":"2026-01-16","builds":{"prod":{"mainJsBytes":2611430,"stylesCssBytes":123907,"totalBytes":2735337}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":2183.2,"calendarUiMs":803.9,"pluginLoadHeapDeltaKb":4396.9,"calendarUiHeapDeltaKb":2094.1,"gcExposed":true}}},"0.12.6":{"date":"2026-01-14","builds":{"prod":{"mainJsBytes":2719974,"stylesCssBytes":123907,"totalBytes":2843881}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":2143.1,"calendarUiMs":755.9,"pluginLoadHeapDeltaKb":4571.5,"calendarUiHeapDeltaKb":2086.2,"gcExposed":true}}},"0.12.5":{"date":"2025-12-05","builds":{"prod":{"mainJsBytes":2620591,"stylesCssBytes":121947,"totalBytes":2742538}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":2221.3,"calendarUiMs":740.8,"pluginLoadHeapDeltaKb":4627.3,"calendarUiHeapDeltaKb":2119.4,"gcExposed":true}}},"0.12.4":{"date":"2025-10-13","builds":{"prod":{"mainJsBytes":2581579,"stylesCssBytes":121947,"totalBytes":2703526}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":2284.3,"calendarUiMs":883.9,"pluginLoadHeapDeltaKb":4525.4,"calendarUiHeapDeltaKb":2092.3,"gcExposed":true}}},"0.12.3.1-beta":{"date":"2025-10-05","builds":{"prod":{"mainJsBytes":2529233,"stylesCssBytes":121947,"totalBytes":2651180}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1936.9,"calendarUiMs":818.5,"pluginLoadHeapDeltaKb":4906.1,"calendarUiHeapDeltaKb":2086.2,"gcExposed":true}}},"0.12.3":{"date":"2025-09-06","builds":{"prod":{"mainJsBytes":2528395,"stylesCssBytes":121947,"totalBytes":2650342}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1835.2,"calendarUiMs":786.1,"pluginLoadHeapDeltaKb":5031.3,"calendarUiHeapDeltaKb":2083.7,"gcExposed":true}}},"0.12.2":{"date":"2025-08-27","builds":{"prod":{"mainJsBytes":2491179,"stylesCssBytes":119752,"totalBytes":2610931}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":1926,"calendarUiMs":797.5,"pluginLoadHeapDeltaKb":4391.9,"calendarUiHeapDeltaKb":2082.2,"gcExposed":true}}},"0.12.1":{"date":"2025-08-25","builds":{"prod":{"mainJsBytes":2475030,"stylesCssBytes":119526,"totalBytes":2594556}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":122.4,"calendarUiMs":1318.4,"pluginLoadHeapDeltaKb":1372.9,"calendarUiHeapDeltaKb":741.5,"gcExposed":true}}},"0.11.8":{"date":"2025-08-06","builds":{"prod":{"mainJsBytes":2534417,"stylesCssBytes":118067,"totalBytes":2652484}},"runtime":null},"0.11.7":{"date":"2025-08-03","builds":{"prod":{"mainJsBytes":2522323,"stylesCssBytes":116854,"totalBytes":2639177}},"runtime":null},"0.11.6":{"date":"2025-08-01","builds":{"prod":{"mainJsBytes":2498420,"stylesCssBytes":116856,"totalBytes":2615276}},"runtime":null},"0.11.5.1":{"date":"2025-07-31","builds":{"prod":{"mainJsBytes":2409929,"stylesCssBytes":116856,"totalBytes":2526785}},"runtime":null},"0.11.4":{"date":"2025-07-29","builds":{"prod":{"mainJsBytes":2379505,"stylesCssBytes":115336,"totalBytes":2494841}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":163.6,"calendarUiMs":269.1,"pluginLoadHeapDeltaKb":1617.3,"calendarUiHeapDeltaKb":76.1,"gcExposed":true}}},"0.11.3":{"date":"2025-07-26","builds":{"prod":{"mainJsBytes":2363022,"stylesCssBytes":114999,"totalBytes":2478021}},"runtime":{"prod":{"runs":3,"vault":"obsidian-bench-vault","obsidianVersion":"1.15.1","obsidianInstallerVersion":"1.15.1","platform":"win32","measuredAt":"2026-12-18","pluginLoadMs":147.8,"calendarUiMs":308.4,"pluginLoadHeapDeltaKb":1597.9,"calendarUiHeapDeltaKb":92.6,"gcExposed":true}}}}}</script>

<!-- BUILD_METRICS_CHART:END -->

## Build Size History

<!-- BUILD_METRICS_TABLE:START -->

| Version | Date | Prod Total | Lean Total |
| :--- | :---: | :---: | :---: |
| `0.13.8.13` | 2026-12-26 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.86 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.68 MB JS · 180.7 KB CSS</span></div> | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.02 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">1.84 MB JS · 180.7 KB CSS</span></div> |
| `0.13.8.12` | 2026-12-22 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.75 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.59 MB JS · 168.4 KB CSS</span></div> | <div style="line-height:1.25;"><strong style="font-size:1.05em;">1.89 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">1.73 MB JS · 165.4 KB CSS</span></div> |
| `0.13.8.11` | 2026-12-18 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">3.01 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.84 MB JS · 171.8 KB CSS</span></div> | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.09 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">1.92 MB JS · 171.8 KB CSS</span></div> |
| `0.13.8.10` | 2026-12-18 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">3.15 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.98 MB JS · 171.8 KB CSS</span></div> | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.18 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.01 MB JS · 171.8 KB CSS</span></div> |
| `0.13.8` | 2026-12-04 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">4.15 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">3.97 MB JS · 186.7 KB CSS</span></div> | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.44 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.26 MB JS · 186.7 KB CSS</span></div> |
| `0.13.7` | 2026-10-21 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">3.57 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">3.42 MB JS · 154.0 KB CSS</span></div> | <div style="line-height:1.25;"><strong style="font-size:1.05em;">1.86 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">1.71 MB JS · 154.0 KB CSS</span></div> |
| `0.13.6` | 2026-09-07 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">3.38 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">3.26 MB JS · 128.2 KB CSS</span></div> | <div style="line-height:1.25;"><strong style="font-size:1.05em;">1.70 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">1.58 MB JS · 128.2 KB CSS</span></div> |
| `0.13.5` | 2026-07-21 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">3.29 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">3.17 MB JS · 123.8 KB CSS</span></div> | <div style="line-height:1.25;"><strong style="font-size:1.05em;">1.61 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">1.49 MB JS · 123.8 KB CSS</span></div> |
| `0.13.4` | 2026-06-21 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">7.44 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">7.26 MB JS · 181.2 KB CSS</span></div> | <div style="line-height:1.25;"><strong style="font-size:1.05em;">1.55 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">1.43 MB JS · 117.3 KB CSS</span></div> |
| `0.13.2` | 2026-05-22 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.59 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.46 MB JS · 142.4 KB CSS</span></div> | — |
| `0.13.1` | 2026-05-15 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.54 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.40 MB JS · 141.6 KB CSS</span></div> | — |
| `0.13.0` | 2026-05-13 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.54 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.40 MB JS · 142.5 KB CSS</span></div> | — |
| `0.12.9` | 2026-05-02 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.41 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.28 MB JS · 137.4 KB CSS</span></div> | — |
| `0.12.8` | 2026-04-03 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.59 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.47 MB JS · 129.0 KB CSS</span></div> | — |
| `0.12.7.1` | 2026-02-28 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.62 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.49 MB JS · 128.1 KB CSS</span></div> | — |
| `0.12.7` | 2026-02-28 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.59 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.47 MB JS · 128.1 KB CSS</span></div> | — |
| `0.12.6.2` | 2026-01-16 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.61 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.49 MB JS · 121.0 KB CSS</span></div> | — |
| `0.12.6` | 2026-01-14 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.71 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.59 MB JS · 121.0 KB CSS</span></div> | — |
| `0.12.5` | 2025-12-05 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.62 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.50 MB JS · 119.1 KB CSS</span></div> | — |
| `0.12.4` | 2025-10-13 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.58 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.46 MB JS · 119.1 KB CSS</span></div> | — |
| `0.12.3.1-beta` | 2025-10-05 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.53 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.41 MB JS · 119.1 KB CSS</span></div> | — |
| `0.12.3` | 2025-09-06 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.53 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.41 MB JS · 119.1 KB CSS</span></div> | — |
| `0.12.2` | 2025-08-27 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.49 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.38 MB JS · 116.9 KB CSS</span></div> | — |
| `0.12.1` | 2025-08-25 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.47 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.36 MB JS · 116.7 KB CSS</span></div> | — |
| `0.11.8` | 2025-08-06 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.53 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.42 MB JS · 115.3 KB CSS</span></div> | — |
| `0.11.7` | 2025-08-03 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.52 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.41 MB JS · 114.1 KB CSS</span></div> | — |
| `0.11.6` | 2025-08-01 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.49 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.38 MB JS · 114.1 KB CSS</span></div> | — |
| `0.11.5.1` | 2025-07-31 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.41 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.30 MB JS · 114.1 KB CSS</span></div> | — |
| `0.11.4` | 2025-07-29 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.38 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.27 MB JS · 112.6 KB CSS</span></div> | — |
| `0.11.3` | 2025-07-26 | <div style="line-height:1.25;"><strong style="font-size:1.05em;">2.36 MB</strong><br><span style="font-size:0.75em;opacity:0.72;white-space:nowrap;">2.25 MB JS · 112.3 KB CSS</span></div> | — |

<!-- BUILD_METRICS_TABLE:END -->

## Runtime Startup Benchmarks (Max-Feature Bench Vault)

Measured against the unmodified production bundle in an isolated `obsidian-bench-vault` (150 Full Note events + 480 Daily Note events across 120 daily notes, all local features and advanced categorization enabled, zero remote providers) using the official Obsidian CLI (`obsidian eval`). Values are **medians** across repeated runs.

- **Load**: Plugin disable → enable → 2 `requestAnimationFrame`s (Phase 1 boot).
- **UI**: Detach existing calendar leaves → execute `full-calendar-remastered:full-calendar-open` → first `.fc-view-harness` paint (Phase 2 hydration).


<!-- RUNTIME_METRICS_TABLE:START -->

| Version | Obsidian | Prod Load | Prod UI | Prod Heap (Load / UI) | Lean Load | Lean UI | Lean Heap (Load / UI) | Runs |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `0.13.8.13` | `1.16.2` (win32) | 250.4 ms | 164.2 ms | +4.33 MB / +1.86 MB | 367.9 ms | 185.5 ms | +4.26 MB / +1.89 MB | 3 |
| `0.13.8.12` | `1.15.1` (win32) | 118.2 ms | 134.0 ms | +4.09 MB / +1.28 MB | 463.9 ms | 135.1 ms | +4.09 MB / +1.39 MB | 3 |
| `0.13.8.11` | `1.15.1` (win32) | 219.5 ms | 200.6 ms | +4.07 MB / +1.79 MB | 145.7 ms | 186.6 ms | +4.09 MB / +1.00 MB | 3 |
| `0.13.8.10` | `1.15.1` (win32) | 1264.6 ms | 425.3 ms | +4.88 MB / +1.75 MB | 1394.7 ms | 462.2 ms | +4.03 MB / +1.56 MB | 3 |
| `0.13.8` | `1.15.1` (win32) | 1452.5 ms | 807.1 ms | +5.35 MB / +2.96 MB | 1439.2 ms | 823.9 ms | +4.83 MB / +2.97 MB | 3 |
| `0.13.7` | `1.15.1` (win32) | 1388.2 ms | 752.6 ms | +5.05 MB / +2.96 MB | 1419.5 ms | 851.9 ms | +5.06 MB / +2.96 MB | 3 |
| `0.13.6` | `1.15.1` (win32) | 5128.2 ms | 2791.0 ms | +5.61 MB / +2.70 MB | 6283.6 ms | 3086.3 ms | +5.71 MB / +2.71 MB | 3 |
| `0.13.5` | `1.15.1` (win32) | 5516.9 ms | 2105.2 ms | +4.27 MB / +2.10 MB | 6037.2 ms | 2219.9 ms | +6.09 MB / +2.08 MB | 3 |
| `0.13.4` | `1.15.1` (win32) | 4743.1 ms | 1772.0 ms | +6.28 MB / +2.12 MB | 5537.0 ms | 2138.9 ms | +6.12 MB / +2.10 MB | 3 |
| `0.13.2` | `1.15.1` (win32) | 3016.3 ms | 1784.8 ms | +6.77 MB / +1.99 MB | — | — | — | 3 |
| `0.13.1` | `1.15.1` (win32) | 3097.4 ms | 1834.9 ms | +5.43 MB / +2.30 MB | — | — | — | 3 |
| `0.13.0` | `1.15.1` (win32) | 2943.7 ms | 1813.8 ms | +5.45 MB / +2.31 MB | — | — | — | 3 |
| `0.12.9` | `1.15.1` (win32) | 2949.7 ms | 1811.5 ms | +5.26 MB / +2.29 MB | — | — | — | 3 |
| `0.12.8` | `1.15.1` (win32) | 2155.6 ms | 772.6 ms | +4.07 MB / +1.82 MB | — | — | — | 3 |
| `0.12.7.1` | `1.15.1` (win32) | 1607.2 ms | 745.0 ms | +3.55 MB / +1.82 MB | — | — | — | 3 |
| `0.12.7` | `1.15.1` (win32) | 5670.2 ms | 854.9 ms | +5.41 MB / +1.49 MB | — | — | — | 3 |
| `0.12.6.2` | `1.15.1` (win32) | 2183.2 ms | 803.9 ms | +4.29 MB / +2.05 MB | — | — | — | 3 |
| `0.12.6` | `1.15.1` (win32) | 2143.1 ms | 755.9 ms | +4.46 MB / +2.04 MB | — | — | — | 3 |
| `0.12.5` | `1.15.1` (win32) | 2221.3 ms | 740.8 ms | +4.52 MB / +2.07 MB | — | — | — | 3 |
| `0.12.4` | `1.15.1` (win32) | 2284.3 ms | 883.9 ms | +4.42 MB / +2.04 MB | — | — | — | 3 |
| `0.12.3.1-beta` | `1.15.1` (win32) | 1936.9 ms | 818.5 ms | +4.79 MB / +2.04 MB | — | — | — | 3 |
| `0.12.3` | `1.15.1` (win32) | 1835.2 ms | 786.1 ms | +4.91 MB / +2.03 MB | — | — | — | 3 |
| `0.12.2` | `1.15.1` (win32) | 1926.0 ms | 797.5 ms | +4.29 MB / +2.03 MB | — | — | — | 3 |
| `0.12.1` | `1.15.1` (win32) | 122.4 ms | 1318.4 ms | +1.34 MB / +0.72 MB | — | — | — | 3 |
| `0.11.4` | `1.15.1` (win32) | 163.6 ms | 269.1 ms | +1.58 MB / +0.07 MB | — | — | — | 3 |
| `0.11.3` | `1.15.1` (win32) | 147.8 ms | 308.4 ms | +1.56 MB / +0.09 MB | — | — | — | 3 |

<!-- RUNTIME_METRICS_TABLE:END -->

## How This Page Is Updated

- Running `pnpm benchmark` ([`tools/run-benchmark.mjs`](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/blob/main/tools/run-benchmark.mjs)) builds both `prod` and `prod:lean` and invokes [`tools/record-build-metrics.mjs`](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/blob/main/tools/record-build-metrics.mjs) after each build finishes. Standalone `pnpm prod` and `pnpm prod:lean` runs do **not** modify benchmark files.
- The recorder updates [`docs/assets/meta/benchmarks.json`](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/blob/main/docs/assets/meta/benchmarks.json) for the current `manifest-beta.json` version and **overwrites only the matching variant** (`prod` or `lean`), leaving the other variant and any future `runtime` benchmark fields untouched.
- The script can also be run standalone (for example, inside GitHub Actions):

```bash
node tools/record-build-metrics.mjs --variant prod
node tools/record-build-metrics.mjs --variant lean
```

## Planned Extensions

The underlying JSON schema (`schemaVersion: 1`) reserves an optional `runtime` object per version so future automated Obsidian desktop benchmarks can record:

- **Phase 1 (Plugin Boot / Lazy Load)**: `onload()` duration and `onLayoutReady()` indexing against a deterministic benchmark vault fixture.
- **Phase 2 (Calendar UI Hydration)**: Time from opening the Calendar view to first interactive paint (when FullCalendar and UI modules load into memory).

## How to Reproduce

All scripts required to reproduce both bundle sizes and runtime timings for the current version are committed to this repository (only the generated `obsidian-bench-vault/` directory is gitignored).

### Prerequisites

- **Node.js** and **`pnpm`** (for building `prod` / `prod:lean` and running the CLI benchmark runner)
- **Python 3** (for generating the deterministic benchmark vault)
- **Obsidian desktop v1.12+** with the official CLI enabled (**Settings → General → Command line interface → Register CLI**)

### Step 1: Generate the Deterministic Benchmark Vault

From the repository root, run:

```bash
python tools/generate_bench_vault.py
```

This creates an isolated `obsidian-bench-vault/` with:

- A fixed PRNG seed (`--seed 42`) so event content, titles, durations, categories, and recurring rules are identical across runs (only dates shift relative to today, or pass `--anchor-date YYYY-MM-DD`).
- **150 Full Note events** in `calendar-fullnote/` (85% single across `±120` days, 15% weekly recurring).
- **120 Daily Notes / 480 events** in `daily-notes/` (Dataview inline-field format).
- A clean `.obsidian/community-plugins.json` enabling **only** `full-calendar-remastered`.
- A generated `.obsidian/plugins/full-calendar-remastered/data.json` with **all local features and advanced categorization enabled** (`categorySettings` for all 5 categories and 17 subcategories) and **zero remote providers** (no network jitter).

### Step 2: Open the Benchmark Vault in Obsidian

Open `obsidian-bench-vault/` in Obsidian desktop and keep it as the active vault window.

### Step 3: Run the Full Benchmark Suite

```bash
pnpm benchmark
```

This interactively confirms that `obsidian-bench-vault` is open, refreshes the fixture dates, and then for both **`prod`** and **`lean`**:

1. Compiles and minifies the unmodified production bundle (`pnpm prod` / `pnpm prod:lean`).
2. Records uncompressed `main.js` and `styles.css` byte counts via [`tools/record-build-metrics.mjs`](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/blob/main/tools/record-build-metrics.mjs).
3. Copies `main.js`, `styles.css`, and `manifest-beta.json` (as `manifest.json`) into `obsidian-bench-vault/.obsidian/plugins/full-calendar-remastered/`.
4. Executes [`tools/benchmark-obsidian-cli.mjs`](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/blob/main/tools/benchmark-obsidian-cli.mjs) via `obsidian eval` (zero debug overhead in `main.js`), measuring median Phase 1 load time, Phase 2 Calendar UI paint time, JS heap deltas, Obsidian version, and OS platform.
5. Writes the updated metrics to [`docs/assets/meta/benchmarks.json`](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/blob/main/docs/assets/meta/benchmarks.json) and regenerates the chart and tables on this page.

### Why `--js-flags=--expose-gc` Is Used

Without explicit garbage collection, Chromium's `performance.memory.usedJSHeapSize` measures the **entire live V8 heap including uncollected temporary garbage**. If V8 happens to run a GC sweep during a measurement, the reported delta can drop sharply or even go negative (pure GC timing noise rather than real memory retained by the plugin).

Launching Obsidian with `--js-flags=--expose-gc` allows [`tools/benchmark-obsidian-cli.mjs`](https://github.com/obsidian-full-calendar-remastered/plugin-full-calendar/blob/main/tools/benchmark-obsidian-cli.mjs) to call `window.gc()` right before both the **before** and **after** heap snapshots (after a short settle delay). This yields reproducible **true retained live JS heap** deltas without adding any debug code to `main.js`.

### Running a Single Variant or Custom Run Count

To benchmark only the currently copied build inside `obsidian-bench-vault` without rebuilding:

```bash
node tools/benchmark-obsidian-cli.mjs --runs 3 --record --variant prod
node tools/benchmark-obsidian-cli.mjs --runs 3 --record --variant lean
```

To inspect exact runtime environments (Obsidian version and OS), refer to the **Obsidian** column in the Runtime Startup Benchmarks table above.
