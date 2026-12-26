function object(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function reading(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function sum(values: unknown[]): number | null {
	const numbers = values.map(reading);
	if (!numbers.length || numbers.some((n) => n === null)) return null;
	return numbers.reduce<number>((total, n) => total + (n ?? 0), 0);
}

/** A bounded Docker stats sample. CPU uses Docker's per-core convention; byte counters are totals, not rates. */
export function readContainerStats(raw: unknown) {
	const body = object(raw);
	const time = typeof body.read === "string" ? Date.parse(body.read) : NaN;
	const cpu = object(body.cpu_stats);
	const previous = object(body.precpu_stats);
	const usage = object(cpu.cpu_usage);
	const previousUsage = object(previous.cpu_usage);
	const nowCpu = reading(usage.total_usage);
	const prevCpu = reading(previousUsage.total_usage);
	const nowSystem = reading(cpu.system_cpu_usage);
	const prevSystem = reading(previous.system_cpu_usage);
	const cores = reading(cpu.online_cpus) || (Array.isArray(usage.percpu_usage) ? usage.percpu_usage.length : 0);
	const cpuRatio =
		nowCpu !== null &&
		prevCpu !== null &&
		nowSystem !== null &&
		prevSystem !== null &&
		nowCpu >= prevCpu &&
		prevSystem > 0 &&
		nowSystem > prevSystem &&
		cores > 0
			? ((nowCpu - prevCpu) / (nowSystem - prevSystem)) * cores
			: null;
	const memory = object(body.memory_stats);
	const memoryUsage = reading(memory.usage);
	const memoryStats = object(memory.stats);
	const inactive = reading(memoryStats.total_inactive_file) ?? reading(memoryStats.inactive_file);
	const memoryBytes =
		memoryUsage !== null && inactive !== null && inactive <= memoryUsage ? memoryUsage - inactive : memoryUsage;
	const networks = Object.values(object(body.networks)).map(object);
	const io = object(body.blkio_stats).io_service_bytes_recursive;
	const devices = Array.isArray(io) ? io.map(object) : [];
	const ioSum = (direction: string) =>
		sum(
			devices
				.filter((item) => typeof item.op === "string" && item.op.toLowerCase() === direction)
				.map((item) => item.value),
		);
	return {
		at: Number.isFinite(time) && time > 0 ? time : null,
		cpuRatio,
		memoryBytes,
		memoryLimit: reading(memory.limit) || null,
		netInBytes: sum(networks.map((nic) => nic.rx_bytes)),
		netOutBytes: sum(networks.map((nic) => nic.tx_bytes)),
		diskReadBytes: ioSum("read"),
		diskWriteBytes: ioSum("write"),
	};
}
