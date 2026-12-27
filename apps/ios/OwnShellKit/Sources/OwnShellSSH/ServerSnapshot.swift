import Foundation

/// A read-only sample. Missing commands and unavailable counters stay nil, never zero.
public struct ServerSnapshot: Sendable {
    public struct Process: Identifiable, Sendable {
        public let id: Int
        public let name: String
        public let cpu: Double?
        public let memory: Double?
    }

    public private(set) var cpu: Double?
    public private(set) var ram: Double?
    public private(set) var disk: Double?
    public private(set) var uptime: Int?
    public private(set) var load: Double?
    public private(set) var running: Int?
    public private(set) var inactive: Int?
    public private(set) var processes: [Process] = []
    private var ticks: (total: Double, idle: Double)?

    public static func read(on connection: SSHConnection, previous: ServerSnapshot?) async throws -> ServerSnapshot {
        let output = try await SSH.run(connection.client, command, maxBytes: 64_000)
        let sample = ServerSnapshot(output, previous: previous)
        guard sample.ticks != nil || sample.cpu != nil || sample.ram != nil || sample.disk != nil ||
                sample.load != nil || sample.uptime != nil || sample.running != nil || !sample.processes.isEmpty else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return sample
    }

    // Only the executable name is requested. Process arguments may contain credentials.
    static let command = #"""
    export LC_ALL=C
    if [ -r /proc/stat ]; then
      awk '/^cpu /{printf "ticks %.0f %.0f\n",$2+$3+$4+$5+$6+$7+$8+$9,$5+$6; exit}' /proc/stat
      awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{if(t>0 && a!="") print "ram",100*(1-a/t)}' /proc/meminfo
      awk '{print "uptime",int($1)}' /proc/uptime
      awk '{print "load",$1}' /proc/loadavg
    elif [ "$(uname -s)" = Darwin ]; then
      sysctl -n vm.loadavg | awk '{print "load",$2}'
      sysctl -n kern.boottime | awk -v now="$(date +%s)" '{printf "uptime %.0f\n",now-$4}'
      top -l 1 -n 0 | awk '/^CPU usage:/{print "cpu",100-$7}'
      vm_stat | awk -v t="$(sysctl -n hw.memsize)" 'NR==1{p=$8} /Pages (free|inactive|speculative):/{free+=$NF} END{if(t>0 && p>0)print "ram",100*(1-free*p/t)}'
    fi
    df -Pk / | awk 'NR==2 && $5 ~ /^[0-9]+%$/{print "disk",$5+0}'
    if ps -p 1 -o pcpu= >/dev/null 2>&1; then
      ps -A -o pid= -o pcpu= -o pmem= -o comm= | sort -k2,2nr | head -5 | awk '{print "proc",$0}'
    elif [ -r /proc/meminfo ]; then
      ps -A -o pid= -o rss= -o comm= 2>/dev/null | sort -k2,2nr | head -5 |
        awk -v mem="$(awk '/MemTotal:/{print $2}' /proc/meminfo)" 'mem>0{print "proc",$1,"-",100*$2/mem,$3}'
    fi
    if command -v docker >/dev/null; then
      if command -v timeout >/dev/null; then
        states=$(timeout 3 docker ps -a --format '{{.State}}' 2>/dev/null) || exit 0
      else
        states=$(docker ps -a --format '{{.State}}' 2>/dev/null) || exit 0
      fi
      printf '%s\n' "$states" | awk '/^running$/{up++;next} /^(created|exited|paused|restarting|removing|dead)$/{down++;next} NF{bad=1} END{if(!bad) print "docker",up+0,down+0}'
    fi
    """#

    init(_ output: String, previous: ServerSnapshot? = nil) {
        for line in output.split(separator: "\n") {
            let fields = line.split(maxSplits: 4, whereSeparator: \.isWhitespace)
            guard fields.count >= 2 else { continue }
            let value = Double(fields[1]).flatMap { $0.isFinite && $0 >= 0 ? $0 : nil }
            switch fields[0] {
            case "ticks":
                guard fields.count == 3, let total = value, let idle = Double(fields[2]), idle >= 0, idle <= total else { continue }
                ticks = (total, idle)
                if let last = previous?.ticks, total > last.total, idle >= last.idle {
                    cpu = max(0, 100 * (1 - (idle - last.idle) / (total - last.total)))
                }
            case "cpu": cpu = value
            case "ram": ram = value
            case "disk": disk = value
            case "uptime": uptime = Int(fields[1]).flatMap { $0 >= 0 ? $0 : nil }
            case "load": load = value
            case "docker" where fields.count == 3:
                guard let up = Int(fields[1]), up >= 0, let down = Int(fields[2]), down >= 0 else { continue }
                running = up
                inactive = down
            case "proc" where fields.count == 5:
                guard processes.count < 5, let pid = Int(fields[1]), !processes.contains(where: { $0.id == pid }) else { continue }
                processes.append(Process(id: pid, name: (String(fields[4]) as NSString).lastPathComponent,
                                         cpu: Double(fields[2]), memory: Double(fields[3])))
            default: continue
            }
        }
    }
}
