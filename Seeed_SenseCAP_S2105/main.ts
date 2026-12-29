import { decodeUplink } from "codec";
import { evaluatePlantCondition } from "plantCondition";

interface OrbiWanMsg {
    dataFrame: string;
    port: number;
}

if (args.event === "OnData") {
    const { dataFrame, port: fPort }: OrbiWanMsg =
        args.messages[0]?.object
        ?? JSON.parse(
            hostApiSync(
                "toString",
                args.messages[0]?.octets ?? [],
                "utf8"
            )
        );

    const bytes = dataFrame.match(/.{1,2}/g)
        ?.map(byte => parseInt(byte, 16)) ?? [];

    const { data } = decodeUplink({ bytes, fPort });

    if (data && Object.keys(data).length > 0) {
        const {
            soilTemperature_C,
            soilMoisture_pct,
            soilEC_mScm,
            battery_pct,
            intervalMinutes
        } = data;

        // Update the device state only when all required
        // properties are available.
        if (
            soilTemperature_C !== undefined &&
            soilMoisture_pct !== undefined &&
            soilEC_mScm !== undefined &&
            battery_pct !== undefined &&
            intervalMinutes !== undefined
        ) {
            result.state = {
                soilTemperature_C,
                soilMoisture_pct,
                soilEC_mScm,
                battery_pct,
                intervalMinutes,
                plantCondition: evaluatePlantCondition(
                    soilMoisture_pct,
                    soilTemperature_C,
                    soilEC_mScm
                )
            };
        }

        // Forward all available decoded measurements.
        result.upstream = [
            { type: "object", object: data }
        ];

        result.idleTimeoutAfterSeconds = 60 * 60;
        result.operationalStatus = "normal";
        result.touch = true;
    }

} else if (args.event === "OnIdleTimeout") {
    result.operationalStatus = "error";
}
