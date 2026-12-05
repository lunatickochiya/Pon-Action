'use strict';
'require baseclass';
'require fs';
'require rpc';
'require uci';

var SYSINFO_HELPER = '/usr/libexec/autoset/sysinfo';
var callOnlineUsers = rpc.declare({ object: 'luci', method: 'getOnlineUsers' });

/* 固件编译时间：helper 输出 os-release 里的 OPENWRT_BUILD_DATE（Unix 时间戳） */
function fmtBuildDate(ts) {
	ts = parseInt(ts, 10);
	if (!ts)
		return '—';

	var date = new Date(ts * 1000);
	if (isNaN(date.getTime()))
		return '—';

	var opts = { dateStyle: 'medium', timeStyle: 'short' },
	    tz = uci.get('system', '@system[0]', 'zonename');

	if (tz)
		opts.timeZone = tz.replace(/ /g, '_');

	try {
		return new Intl.DateTimeFormat(undefined, opts).format(date);
	}
	catch (e) {
		return date.toLocaleString();
	}
}

/* helper 输出 KEY=VALUE，一行一项 */
function parseKV(out) {
	var kv = {};

	String(out || '').split('\n').forEach(function(line) {
		var pos = line.indexOf('=');

		if (pos > 0)
			kv[line.substring(0, pos)] = line.substring(pos + 1);
	});

	return kv;
}

/* helper 里的多行字段用字面量 \n 编码，这里还原成换行 */
function text(txt) {
	return E('span', { 'style': 'white-space:pre-line' },
		(txt == null || txt === '') ? '—' : String(txt).replace(/\\n/g, '\n'));
}

function row(label, valueEl) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', 'width': '33%' }, [ label ]),
		E('td', { 'class': 'td left', 'colspan': '2' }, [ valueEl ])
	]);
}

function sourceRow() {
	return row('源代码', E('span', {}, [
		E('a', {
			'href': 'https://github.com/lunatickochiya',
			'target': '_blank',
			'rel': 'noopener'
		}, [ 'Project OpenWrt' ]),
		' / ',
		E('a', {
			'href': 'https://github.com/lunatickochiya/AP-action',
			'target': '_blank',
			'rel': 'noopener'
		}, [ 'Powered By 2U4U' ])
	]));
}

function runCmd(command) {
	return L.resolveDefault(fs.exec(command), null);
}

/*
 * 优先读 /usr/libexec/autoset/sysinfo。
 * 老固件没有这个 helper 时退回 /sbin/tempinfo、/sbin/usage、/sbin/cpuinfo，
 * 这样单独更新本文件也能显示数据。
 */
function readHelper() {
	return L.resolveDefault(fs.exec(SYSINFO_HELPER), null).then(function(res) {
		if (res && res.stdout && res.stdout.trim())
			return res;

		return Promise.all([
			runCmd('/sbin/tempinfo'),
			runCmd('/sbin/usage'),
			runCmd('/sbin/cpuinfo'),
			L.resolveDefault(fs.read('/etc/os-release'), ''),
			L.resolveDefault(fs.read('/etc/bench.log'), '')
		]).then(function(r) {
			var lines = [];

			if (r[0] && r[0].stdout)
				lines.push('TEMPINFO=' + r[0].stdout.trim());
			if (r[1] && r[1].stdout)
				lines.push('USAGE=' + r[1].stdout.trim());
			if (r[2] && r[2].stdout)
				lines.push('CPUINFO=' + r[2].stdout.trim());

			var build = (String(r[3] || '').match(/^OPENWRT_BUILD_DATE=["']?([0-9]+)/m) || [])[1];
			if (build)
				lines.push('BUILDDATE=' + build);

			var bench = (String(r[4] || '').match(/CpuMark[^0-9]*([0-9.]+)/) || [])[1];
			if (bench)
				lines.push('CPUBENCH=' + bench);

			return { stdout: lines.join('\n') };
		});
	});
}

/* /proc/stat 两组采样，计算每个核心的占用率 */
function parseCpuStat(out) {
	var stat = {};

	String(out || '').split('\n').forEach(function(line) {
		var m = line.match(/^cpu(\d*)\s+(.+)$/);

		if (!m)
			return;

		var f = m[2].trim().split(/\s+/).map(Number),
		    total = 0;

		for (var i = 0; i < 8; i++)
			total += f[i] || 0;

		stat[m[1] ? 'cpu' + m[1] : 'cpu'] = {
			total: total,
			idle: (f[3] || 0) + (f[4] || 0)
		};
	});

	return stat;
}

function readCpuUsage() {
	return L.resolveDefault(fs.read('/proc/stat'), '').then(function(first) {
		return new Promise(function(resolve) {
			setTimeout(function() {
				L.resolveDefault(fs.read('/proc/stat'), '').then(function(second) {
					var a = parseCpuStat(first),
					    b = parseCpuStat(second),
					    usage = {};

					Object.keys(b).forEach(function(key) {
						if (!a[key])
							return;

						var dt = b[key].total - a[key].total,
						    di = b[key].idle - a[key].idle;

						if (dt > 0)
							usage[key] = Math.max(0, Math.min(100, Math.round((dt - di) * 100 / dt)));
					});

					resolve(usage);
				});
			}, 600);
		});
	});
}

function parseLoad(out) {
	var p = String(out || '').trim().split(/\s+/);

	return {
		load1: p[0] || '—',
		load5: p[1] || '—',
		load15: p[2] || '—',
		procs: p[3] || '—'
	};
}

function wifiLabels() {
	var labels = [],
	    sections = [];

	try {
		sections = uci.sections('wireless', 'wifi-device') || [];
	}
	catch (e) {
		sections = [];
	}

	sections.forEach(function(s) {
		var band = String(s.band || s.hwmode || '').toLowerCase(),
		    label = s['.name'] || '';

		if (band == '2g' || band.indexOf('11g') >= 0 || band.indexOf('11b') >= 0)
			label = '2.4G';
		else if (band == '5g' || band.indexOf('11a') >= 0)
			label = '5G';
		else if (band == '6g' || band.indexOf('11be') >= 0)
			label = '6G';

		labels.push(label);
	});

	return labels;
}

/* CPU: 68.4°C, WiFi: 56.0°C 56.0°C, PON: 55.1°C -> 每项一行 */
function tempLines(str, labels) {
	var out = [];

	String(str || '').split(/,\s*/).forEach(function(part) {
		var pos = part.indexOf(':');

		if (pos < 0) {
			if (part.trim())
				out.push(part.trim());
			return;
		}

		var name = part.slice(0, pos).trim(),
		    value = part.slice(pos + 1).trim();

		if (name.toLowerCase() == 'wifi') {
			value.split(/\s+/).filter(Boolean).forEach(function(v, i) {
				out.push('WiFi ' + (labels[i] || (i + 1)) + ': ' + v);
			});
		}
		else {
			out.push(name + ': ' + value);
		}
	});

	if (!out.some(function(l) { return l.indexOf('CPU:') === 0; }))
		out.unshift('CPU: —');

	return out.length ? out.join('\n') : '—';
}

/* CPU: 5% USR: 0% SYS: 4% PPE: 0 (IPv4: 0 IPv6: 0) -> 多行 */
function usageLines(str) {
	var s = String(str || '').trim(),
	    out = [];

	if (!s)
		return out;

	var cpu = (s.match(/CPU:\s*([0-9.]+%)/) || [])[1],
	    usr = (s.match(/USR:\s*([0-9.]+%)/) || [])[1],
	    sys = (s.match(/SYS:\s*([0-9.]+%)/) || [])[1];

	if (cpu)
		out.push('总占用: ' + cpu + (usr || sys ? ' (USR ' + (usr || '—') + ' / SYS ' + (sys || '—') + ')' : ''));

	var npu = (s.match(/NPU:\s*([^ ]+)/) || [])[1];
	if (npu)
		out.push('NPU: ' + npu);

	var ecm = (s.match(/ECM:\s*([^ ]+)/) || [])[1];
	if (ecm)
		out.push('ECM: ' + ecm);

	var ppe = s.match(/(PPE\d*):\s*(\d+)\s*\(IPv4:\s*(\d+)\s+IPv6:\s*(\d+)\)/);
	if (ppe)
		out.push(ppe[1] + ': ' + ppe[2] + ' (IPv4 ' + ppe[3] + ' / IPv6 ' + ppe[4] + ')');

	return out;
}

function coreText(cpu) {
	var keys = Object.keys(cpu || {}).filter(function(k) {
		return /^cpu\d+$/.test(k);
	}).sort(function(a, b) {
		return parseInt(a.slice(3), 10) - parseInt(b.slice(3), 10);
	});

	if (!keys.length)
		return '—';

	return keys.map(function(k) {
		return 'CPU' + k.slice(3) + ': ' + cpu[k] + '%';
	}).join('  ');
}

function loadText(load) {
	if (!load || load.procs == '—')
		return '—';

	return load.load1 + ' / ' + load.load5 + ' / ' + load.load15 +
	       ' (1/5/15 分钟)  ·  ' + load.procs.replace('/', ' 运行 / ') + ' 总计';
}

return baseclass.extend({
	title: '系统信息',

	load: function() {
		return Promise.all([
			readHelper(),
			L.resolveDefault(fs.read('/proc/loadavg'), ''),
			readCpuUsage(),
			L.resolveDefault(uci.load('system')),
			L.resolveDefault(uci.load('wireless')),
			L.resolveDefault(callOnlineUsers(), null)
		]);
	},

	render: function(data) {
		data = data || [];

		var kv = parseKV(data[0] && data[0].stdout),
		    load = parseLoad(data[1]),
		    cpu = data[2] || {},
		    online = data[5] && data[5].onlineusers,
		    cpumark = parseFloat(kv.CPUBENCH),
		    freq = (String(kv.CPUINFO || '').match(/([0-9.]+\s*MHz)/) || [])[1],
		    temps = tempLines(kv.TEMPINFO, wifiLabels()),
		    usage = usageLines(kv.USAGE);

		if (!usage.length && cpu.cpu != null)
			usage.push('总占用: ' + cpu.cpu + '%');

		return E('table', { 'class': 'table' }, [
			row('固件编译时间', E('span', {}, fmtBuildDate(kv.BUILDDATE))),
			row('CPU 信息', text(kv.CPUINFO)),
			row('温度', text(temps)),
			row('使用率', text(usage.join('\n'))),
			row('每核使用率', E('span', {}, coreText(cpu))),
			row('系统负载 / 进程', E('span', {}, loadText(load))),
			row('CPU 频率', E('span', {}, freq || '—')),
			row('在线用户', E('span', {}, (online != null) ? String(online) : (kv.USERS || '—'))),
			row('CPU 跑分', E('span', {}, isFinite(cpumark) ? ('CpuMark ' + cpumark.toFixed(1) + ' 分') : '—')),
			sourceRow()
		]);
	}
});
