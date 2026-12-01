import { z } from 'zod';

export const CCEPWeightsSchema = z
  .object({
    w1: z.number().finite().gt(0, 'w1 must be greater than 0').max(1),
    w2: z.number().finite().gt(0, 'w2 must be greater than 0').max(1),
    w3: z.number().finite().gt(0, 'w3 must be greater than 0').max(1),
    w4: z.number().finite().gt(0, 'w4 must be greater than 0').max(1),
  })
  .refine(
    (w) => Math.abs(w.w1 + w.w2 + w.w3 + w.w4 - 1.0) <= 0.01,
    { message: 'Weights w1 + w2 + w3 + w4 must sum to 1.0 within ±0.01' }
  );

export const UpdateSettingsInputSchema = z.object({
  ccepThreshold: z
    .number()
    .finite()
    .gt(0, 'ccepThreshold must be > 0')
    .lte(1, 'ccepThreshold must be <= 1')
    .optional(),
  weights: CCEPWeightsSchema.optional(),
  reversibilityMap: z
    .record(z.number().finite().min(0, 'Reversibility must be >= 0').max(1, 'Reversibility must be <= 1'))
    .optional(),
});

export const SettingsResponseSchema = z.object({
  version: z.number().optional(),
  ccepThreshold: z.number(),
  weights: z.object({
    w1: z.number(),
    w2: z.number(),
    w3: z.number(),
    w4: z.number(),
  }),
  reversibilityMap: z.record(z.number()),
  updatedAt: z.string(),
});

export type UpdateSettingsInput = z.infer<typeof UpdateSettingsInputSchema>;
export type SettingsResponse = z.infer<typeof SettingsResponseSchema>;
