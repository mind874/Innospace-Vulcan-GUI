import { z } from "zod";
import {
  convertLegacyAutosequenceStepsToWindows,
  findAutosequenceWindowConflicts
} from "./autosequence";

const valveTypeSchema = z.enum(["NO", "NC"]);
const outputKindSchema = z.enum(["VALVE", "SPARK", "SPARE"]);
const outputRoleSchema = z.enum([
  "GOX_MAIN",
  "CH4_MAIN",
  "PRESS_1",
  "PRESS_2",
  "SPARK_POWER",
  "GENERIC"
]);
const outputRoleLegacySchema = z.enum([
  "GOX_MAIN",
  "CH4_MAIN",
  "PRESS_1",
  "PRESS_2",
  "VENT_NO_1",
  "VENT_NO_2",
  "SPARK_POWER",
  "GENERIC"
]);

const relayAddressSchema = z.object({
  channel: z.number().int().min(1).max(8)
});

const relayAddressLoadSchema = z.object({
  channel: z.number().int().min(1).max(12)
});

const logicalOutputSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: outputKindSchema,
  valveType: valveTypeSchema.optional(),
  role: outputRoleLegacySchema.transform((role) => {
    if (role === "VENT_NO_1" || role === "VENT_NO_2") {
      return "GENERIC";
    }
    return outputRoleSchema.parse(role);
  }),
  address: relayAddressSchema,
  critical: z.boolean()
});

const logicalOutputLoadSchema = logicalOutputSchema.extend({
  address: relayAddressLoadSchema
});

const setValveActionSchema = z.object({
  kind: z.literal("SET_VALVE_POSITION"),
  outputId: z.string().min(1),
  open: z.boolean()
});

const setCoilActionSchema = z.object({
  kind: z.literal("SET_COIL"),
  outputId: z.string().min(1),
  energized: z.boolean()
});

const autoseqActionSchema = z.discriminatedUnion("kind", [setValveActionSchema, setCoilActionSchema]);

const autosequenceWindowSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  outputId: z.string().min(1),
  startAtMs: z.number().int().min(0).max(600_000),
  durationMs: z.number().int().min(1).max(600_000)
});

const legacyAutosequenceStepSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  delayMs: z.number().int().min(0).max(600_000),
  actions: z.array(autoseqActionSchema)
});

const pressureChannelCalibrationSchema = z.object({
  enabled: z.boolean(),
  voltageLow: z.number().finite(),
  valueLow: z.number().finite(),
  voltageHigh: z.number().finite(),
  valueHigh: z.number().finite(),
  unit: z.string().trim().min(1).max(16)
});

const pressureCalibrationDefaults = {
  faultLowVoltage: 0.01,
  channels: {
    p1_v: { enabled: true, voltageLow: 0.48, valueLow: 0, voltageHigh: 2.4, valueHigh: 25, unit: "bar" },
    p2_v: { enabled: true, voltageLow: 0.48, valueLow: 0, voltageHigh: 2.4, valueHigh: 25, unit: "bar" },
    p3_v: { enabled: true, voltageLow: 0.48, valueLow: 0, voltageHigh: 2.4, valueHigh: 25, unit: "bar" },
    p4_v: { enabled: true, voltageLow: 0.48, valueLow: 0, voltageHigh: 2.4, valueHigh: 25, unit: "bar" },
    p5_v: { enabled: true, voltageLow: 0.48, valueLow: 0, voltageHigh: 2.4, valueHigh: 25, unit: "bar" },
    p6_v: { enabled: true, voltageLow: 0.48, valueLow: 0, voltageHigh: 2.4, valueHigh: 25, unit: "bar" },
    p7_v: { enabled: true, voltageLow: 0.48, valueLow: 0, voltageHigh: 2.4, valueHigh: 25, unit: "bar" },
    p8_v: { enabled: true, voltageLow: 0.48, valueLow: 0, voltageHigh: 2.4, valueHigh: 250, unit: "bar" },
    p9_v: { enabled: true, voltageLow: 0.48, valueLow: 0, voltageHigh: 2.4, valueHigh: 250, unit: "bar" }
  }
} as const;

const pressureCalibrationSchema = z.object({
  faultLowVoltage: z.number().nonnegative().max(1),
  channels: z.object({
    p1_v: pressureChannelCalibrationSchema,
    p2_v: pressureChannelCalibrationSchema,
    p3_v: pressureChannelCalibrationSchema,
    p4_v: pressureChannelCalibrationSchema,
    p5_v: pressureChannelCalibrationSchema,
    p6_v: pressureChannelCalibrationSchema,
    p7_v: pressureChannelCalibrationSchema,
    p8_v: pressureChannelCalibrationSchema,
    p9_v: pressureChannelCalibrationSchema
  })
});

const loadCellCalibrationDefaults = {
  enabled: false,
  mode: "TWO_POINT",
  rawLow: 0,
  valueLow: 0,
  rawHigh: 1000,
  valueHigh: 1000,
  points: [] as Array<{ id: string; raw: number; value: number }>,
  unit: "N"
} as const;

const loadCellCalibrationPointSchema = z.object({
  id: z.string().min(1),
  raw: z.number().finite(),
  value: z.number().finite()
});

const loadCellCalibrationSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(["TWO_POINT", "PIECEWISE"]).default("TWO_POINT"),
  rawLow: z.number().finite(),
  valueLow: z.number().finite(),
  rawHigh: z.number().finite(),
  valueHigh: z.number().finite(),
  points: z.array(loadCellCalibrationPointSchema).max(32).default([]),
  unit: z.string().trim().min(1).max(16)
});

const thermocoupleCalibrationChannelDefaults = {
  enabled: false,
  gain: 1,
  offset: 0
} as const;

const thermocoupleCalibrationSchema = z.object({
  channels: z.object({
    tc1C: z.object({
      enabled: z.boolean(),
      gain: z.number().finite(),
      offset: z.number().finite()
    }),
    tc2C: z.object({
      enabled: z.boolean(),
      gain: z.number().finite(),
      offset: z.number().finite()
    }),
    tc3C: z.object({
      enabled: z.boolean(),
      gain: z.number().finite(),
      offset: z.number().finite()
    }),
    tc4C: z.object({
      enabled: z.boolean(),
      gain: z.number().finite(),
      offset: z.number().finite()
    })
  })
});

const thermocoupleCalibrationDefaults = {
  channels: {
    tc1C: { ...thermocoupleCalibrationChannelDefaults },
    tc2C: { ...thermocoupleCalibrationChannelDefaults },
    tc3C: { ...thermocoupleCalibrationChannelDefaults },
    tc4C: { ...thermocoupleCalibrationChannelDefaults }
  }
} as const;

function validateActionCompatibility(
  config: {
    outputs: Array<z.infer<typeof logicalOutputSchema>>;
    armPreset: Array<z.infer<typeof autoseqActionSchema>>;
    autosequenceTemplate: Array<z.infer<typeof autosequenceWindowSchema>>;
  },
  ctx: z.RefinementCtx
): void {
  const outputById = new Map(config.outputs.map((output) => [output.id, output]));
  const seenChannels = new Map<number, string>();
  for (const [index, output] of config.outputs.entries()) {
    const existing = seenChannels.get(output.address.channel);
    if (existing) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["outputs", index, "address", "channel"],
        message: `Channel ${output.address.channel} is already assigned to '${existing}'`
      });
    } else {
      seenChannels.set(output.address.channel, output.name);
    }
  }

  const validateAction = (
    action: z.infer<typeof autoseqActionSchema>,
    path: Array<string | number>
  ) => {
    const output = outputById.get(action.outputId);
    if (!output) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...path, "outputId"],
        message: `Unknown output '${action.outputId}'`
      });
      return;
    }
    if (action.kind === "SET_VALVE_POSITION" && output.kind !== "VALVE") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...path, "kind"],
        message: `Output '${output.name}' does not support valve-position actions`
      });
    }
  };

  config.armPreset.forEach((action, index) => validateAction(action, ["armPreset", index]));
  config.autosequenceTemplate.forEach((window, index) => {
    const output = outputById.get(window.outputId);
    if (!output) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["autosequenceTemplate", index, "outputId"],
        message: `Unknown output '${window.outputId}'`
      });
    }
  });

  const conflicts = findAutosequenceWindowConflicts(config.autosequenceTemplate);
  conflicts.forEach((conflict) => {
    const output = outputById.get(conflict.outputId);
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["autosequenceTemplate", conflict.secondIndex, "startAtMs"],
      message: `Autosequence windows overlap on '${output?.name ?? conflict.outputId}'`
    });
  });
}

const standConfigBaseSchema = z.object({
  serial: z.object({
    portPath: z.string(),
    baud: z.number().int().positive(),
    transportMode: z.literal("USB").default("USB")
  }),
  outputs: z.array(logicalOutputSchema),
  armPreset: z.array(autoseqActionSchema),
  autosequenceTemplate: z.array(autosequenceWindowSchema),
  policy: z.object({
    manualAllowsCritical: z.boolean(),
    abortRequiresClear: z.boolean()
  }),
  pressureCalibration: pressureCalibrationSchema.optional().default(pressureCalibrationDefaults),
  loadCellCalibration: loadCellCalibrationSchema.optional().default(loadCellCalibrationDefaults),
  thermocoupleCalibration: thermocoupleCalibrationSchema.optional().default(thermocoupleCalibrationDefaults)
});

const standConfigLoadBaseSchema = z
  .object({
    serial: z.object({
      portPath: z.string(),
      baud: z.number().int().positive(),
      transportMode: z.literal("USB").default("USB")
    }),
    outputs: z.array(logicalOutputLoadSchema),
    armPreset: z.array(autoseqActionSchema),
    autosequenceTemplate: z.array(z.unknown()),
    policy: z.object({
      manualAllowsCritical: z.boolean(),
      abortRequiresClear: z.boolean()
    }),
    pressureCalibration: pressureCalibrationSchema.optional().default(pressureCalibrationDefaults),
    loadCellCalibration: loadCellCalibrationSchema.optional().default(loadCellCalibrationDefaults),
    thermocoupleCalibration: thermocoupleCalibrationSchema.optional().default(thermocoupleCalibrationDefaults)
  })
  .transform((config, ctx) => {
    const parsedWindows: Array<z.infer<typeof autosequenceWindowSchema>> = [];
    const parsedLegacySteps: Array<z.infer<typeof legacyAutosequenceStepSchema>> = [];
    let templateMode: "WINDOWS" | "LEGACY" | null = null;

    config.autosequenceTemplate.forEach((entry, index) => {
      const windowResult = autosequenceWindowSchema.safeParse(entry);
      if (windowResult.success) {
        if (templateMode === "LEGACY") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["autosequenceTemplate", index],
            message: "Autosequence template mixes legacy steps with timeline windows"
          });
          return;
        }
        templateMode = "WINDOWS";
        parsedWindows.push(windowResult.data);
        return;
      }

      const legacyResult = legacyAutosequenceStepSchema.safeParse(entry);
      if (legacyResult.success) {
        if (templateMode === "WINDOWS") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["autosequenceTemplate", index],
            message: "Autosequence template mixes timeline windows with legacy steps"
          });
          return;
        }
        templateMode = "LEGACY";
        parsedLegacySteps.push(legacyResult.data);
        return;
      }

      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["autosequenceTemplate", index],
        message: "Invalid autosequence entry"
      });
    });

    return {
      ...config,
      autosequenceTemplate:
        templateMode === "LEGACY"
          ? convertLegacyAutosequenceStepsToWindows(parsedLegacySteps, config.outputs)
          : parsedWindows
    };
  });

export const standConfigSchema = standConfigBaseSchema.superRefine((config, ctx) => {
  validateActionCompatibility(config, ctx);
});

export const standConfigLoadSchema = standConfigLoadBaseSchema;

export type StandConfigSchema = z.infer<typeof standConfigSchema>;
