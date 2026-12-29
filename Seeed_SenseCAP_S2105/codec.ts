// TypeScript codec for Seeed SenseCAP S2105
// - Uplink decoding: extracts soilTemperature_C, soilMoisture_pct, soilEC_mScm.
//   Rule is: parse LE → signed 32-bit → divide by 1000 → map by ID.
// - Downlink: encode/decode "set_interval" and "reboot" (FPort = 2)

export interface Input {
    bytes: number[];
    fPort: number;
}

export interface Output {
    data?: {
        soilTemperature_C?: number;  // °C
        soilMoisture_pct?: number;   // % VWC
        soilEC_mScm?: number;        // mS/cm (aka dS/m)
        battery_pct?: number;        // %
        intervalMinutes?: number;    // minutes
    }
    warnings?: string[];
    errors?: string[];
}

/* ---------- IDs & helpers ---------- */

enum Id {
    SOIL_TEMPERATURE = 0x1006,
    SOIL_MOISTURE    = 0x1007,
    SOIL_EC          = 0x100C,
    PORE_EC          = 0x106C,
    DIELECTRIC       = 0x106D,
    BATTERY_BLOCK    = 0x0007,
}

const DL_FPORT = 2 as const;
const PREP_L = 0x11;
const PREP_H = 0x22;

// Precomputed downlink command bytes (with CRC) from device docs
const INTERVAL_PRESET: Readonly<Record<number, number[]>> = {
    1:  [0x00,0x89,0x00, PREP_L,PREP_H, 0x01,0x00, 0x90,0x50],
    5:  [0x00,0x89,0x00, PREP_L,PREP_H, 0x05,0x00, 0xF0,0x37],
    10: [0x00,0x89,0x00, PREP_L,PREP_H, 0x0A,0x00, 0x38,0xB4],
    15: [0x00,0x89,0x00, PREP_L,PREP_H, 0x0F,0x00, 0x80,0xCA],
    20: [0x00,0x89,0x00, PREP_L,PREP_H, 0x14,0x00, 0xB9,0xBB],
    30: [0x00,0x89,0x00, PREP_L,PREP_H, 0x1E,0x00, 0xC9,0x46],
    60: [0x00,0x89,0x00, PREP_L,PREP_H, 0x3C,0x00, 0x4A,0x56],
} as const;

const REBOOT_BYTES = [0x00,0xC8,0x00,0x00,0x00,0x00,0x00,0x2B,0x26] as const;

function u16le(b: number[], i: number): number {
    return (b[i] & 0xFF) | ((b[i + 1] & 0xFF) << 8);
}

function i32le(b: number[], i: number): number {
    const n = (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >> 0;
    return n;
}

function round3(x: number): number {
    return Math.round(x * 1000) / 1000;
}

/* ---------- Uplink ---------- */

export function decodeUplink(input: Input): Output {
    const { bytes, fPort } = input;

    if (!bytes || bytes.length === 0 || bytes.every(v => v === 0)) {
        return { warnings: ["Empty or all-zero payload received."] };
    }

    // S2105 always uses FPort 2
    if (fPort !== 2) {
        return { errors: [`Unknown FPort: ${fPort}`] };
    }

    const warnings: string[] = [];

    // Payload is made of 7-byte records: [1 ch][2 id LE][4 value LE]
    let usable = bytes.length;
    if (bytes.length % 7 === 2) {
        usable -= 2; // ignore trailing 2-byte device CRC
        warnings.push("Trailing 2 bytes ignored (device CRC).");
    }
    if (usable % 7 !== 0) {
        return { errors: ["Invalid payload length (not a multiple of 7 bytes)."] };
    }

    let soilTemperature_C: number | undefined = undefined;
    let soilMoisture_pct: number | undefined = undefined;
    let soilEC_mScm: number | undefined = undefined;
    let battery_pct: number | undefined = undefined;
    let intervalMinutes: number | undefined = undefined;

    for (let i = 0; i < usable; i += 7) {
        // const channel = bytes[i]; // channel available but not needed
        const id = u16le(bytes, i + 1);
        const raw = i32le(bytes, i + 3);
        const value = raw / 1000.0;

        switch (id) {
            case Id.SOIL_TEMPERATURE:
                soilTemperature_C = round3(value);
                break;
            case Id.SOIL_MOISTURE:
                soilMoisture_pct = round3(value);
                break;
            case Id.SOIL_EC:
                soilEC_mScm = round3(value);
                break;
            case Id.BATTERY_BLOCK:
                // raw packs two unsigned 16-bit integers: [intervalMinutes | battery%] (hi|lo)
                const u = raw >>> 0;
                battery_pct = u & 0xFFFF;
                intervalMinutes = (u >>> 16) & 0xFFFF; 
                break;
            default:
                // ignore non-measurement IDs silently
                break;
        }
    }

    const data: Output["data"] = {};
    if (soilTemperature_C !== undefined) data.soilTemperature_C = soilTemperature_C;
    if (soilMoisture_pct !== undefined)  data.soilMoisture_pct  = soilMoisture_pct;
    if (soilEC_mScm !== undefined)       data.soilEC_mScm       = soilEC_mScm;
    if (battery_pct !== undefined)       data.battery_pct       = battery_pct;
    if (intervalMinutes !== undefined)   data.intervalMinutes   = intervalMinutes;

    if (Object.keys(data).length === 0) {
        warnings.push("No measurement records found.");
    }

    return { data, warnings: warnings.length ? warnings : undefined };
}


/* ---------- Downlink: encode/decode ---------- */

export interface DownlinkInput {
    data: {
        command: "set_interval" | "reboot";
        minutes?: number;         // required for set_interval; supported: 1,5,10,15,20,30,60
        prepareId?: number;       // optional 16-bit, default 0x2211
    };
}

export interface DownlinkOutput {
    fPort: number;
    bytes: number[];
    warnings?: string[];
    errors?: string[];
}

export function encodeDownlink(input: DownlinkInput): DownlinkOutput {
    const out: DownlinkOutput = { fPort: DL_FPORT, bytes: [] };
    const cmd = input?.data?.command;

    if (cmd === "set_interval") {
        const minutes = input.data.minutes;
        const tpl = minutes != null ? INTERVAL_PRESET[minutes] : undefined;

        if (typeof minutes !== "number") {
            return { fPort: DL_FPORT, bytes: [], errors: ["'minutes' is required (number)."] };
        }
        if (!tpl) {
            return {
                fPort: DL_FPORT,
                bytes: [],
                errors: [`Unsupported minutes: ${minutes}. Supported: 1,5,10,15,20,30,60.`],
            };
        }

        // Clone and optionally patch prepareId (positions 3-4 are little-endian prepareId)
        const bytes = tpl.slice();
        if (typeof input.data.prepareId === "number") {
            const pid = input.data.prepareId & 0xFFFF;
            bytes[3] = pid & 0xFF;
            bytes[4] = (pid >> 8) & 0xFF;
        }
        out.bytes = bytes;
        return out;
    }

    if (cmd === "reboot") {
        out.bytes = Array.from(REBOOT_BYTES);
        return out;
    }

    return { fPort: DL_FPORT, bytes: [], errors: [`Unknown command: ${String(cmd)}`] };
}

export interface DownlinkDecodeInput {
    bytes: number[];
    fPort: number;
}

export interface DownlinkDecodeOutput {
    data?: { command: "set_interval" | "reboot"; minutes?: number; prepareId?: number };
    warnings?: string[];
    errors?: string[];
}

export function decodeDownlink(input: DownlinkDecodeInput): DownlinkDecodeOutput {
    const { bytes, fPort } = input;

    if (!bytes || bytes.length === 0) {
        return { errors: ["Empty payload."] };
    }
    const warnings: string[] = [];
    if (fPort !== DL_FPORT) {
        warnings.push(`Unexpected fPort ${fPort} (expected ${DL_FPORT}).`);
    }

    // set_interval: 9 bytes, starts with 00 89 00
    if (bytes.length === 9 && bytes[0] === 0x00 && bytes[1] === 0x89 && bytes[2] === 0x00) {
        const prepL = bytes[3];
        const prepH = bytes[4];
        const dutyL = bytes[5];
        const dutyH = bytes[6];
        const minutes = (dutyH << 8) | dutyL;

        warnings.push("CRC not verified in codec.");
        return {
            data: { command: "set_interval", minutes, prepareId: (prepH << 8) | prepL },
            warnings,
        };
    }

    // reboot: 9 bytes, starts with 00 C8
    if (bytes.length === 9 && bytes[0] === 0x00 && bytes[1] === 0xC8) {
        warnings.push("CRC not verified in codec.");
        return { data: { command: "reboot" }, warnings };
    }

    return { errors: ["Unknown downlink format."], warnings: warnings.length ? warnings : undefined };
}
