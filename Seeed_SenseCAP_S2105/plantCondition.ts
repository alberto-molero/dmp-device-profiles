export enum PlantCondition {
    OK = "OK",
    NEEDS_WATER = "NEEDS_WATER",
    TOO_WET = "TOO_WET",
    COLD_STRESS = "COLD_STRESS",
    HEAT_STRESS = "HEAT_STRESS",
    HIGH_SALINITY = "HIGH_SALINITY",
    NEEDS_FERTILIZER = "NEEDS_FERTILIZER",
}

export function evaluatePlantCondition(
    soilMoisture_pct?: number,
    soilTemperature_C?: number,
    soilEC_mScm?: number
): PlantCondition {
    const rules: { when: boolean; state: PlantCondition }[] = [
        { when: soilMoisture_pct !== undefined && soilMoisture_pct < 12, state: PlantCondition.NEEDS_WATER },
        { when: soilMoisture_pct !== undefined && soilMoisture_pct > 60, state: PlantCondition.TOO_WET },
        { when: soilTemperature_C !== undefined && soilTemperature_C < 10, state: PlantCondition.COLD_STRESS },
        { when: soilTemperature_C !== undefined && soilTemperature_C > 32, state: PlantCondition.HEAT_STRESS },
        { when: soilEC_mScm !== undefined && soilEC_mScm >= 2.0, state: PlantCondition.HIGH_SALINITY },
        {
            when:
                soilEC_mScm !== undefined &&
                soilMoisture_pct !== undefined &&
                soilMoisture_pct >= 15 &&
                soilEC_mScm < 0.1,
            state: PlantCondition.NEEDS_FERTILIZER,
        },
    ];

    const match = rules.find(r => r.when);
    return match ? match.state : PlantCondition.OK;
}
