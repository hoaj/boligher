import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

const apiKey = process.env.DEEPINFRA_API_KEY;
if (!apiKey) {
  console.error("Missing DEEPINFRA_API_KEY. Add it to .env (see .env.example).");
  process.exit(1);
}

/**
 * DeepInfra via the generic OpenAI-compatible provider rather than
 * `@ai-sdk/deepinfra`, purely for `supportsStructuredOutputs`.
 *
 * The dedicated package hard-codes that flag off, so the AI SDK drops the JSON
 * schema from the request and only emits a warning. The model then invents its
 * own field names and enum values and every response fails validation. The
 * DeepInfra API itself accepts `response_format: {type: "json_schema",
 * strict: true}` and honours it — verified against the raw endpoint.
 */
const deepinfra = createOpenAICompatible({
  name: "deepinfra",
  baseURL: "https://api.deepinfra.com/v1/openai",
  apiKey,
  supportsStructuredOutputs: true,
});

/**
 * Gemma, not GLM: on EuroEval's Danish NLU board gemma-4-31B-it ranks first of
 * 257 evaluated models, and Gemma is consistently strong on Danish at every
 * size while GLM has no published Danish evaluation at all. It is also roughly
 * a third of the price per call. Danish accuracy is what this pipeline is
 * bottlenecked on, so the model is chosen on that and not on cost.
 */
export const MODEL_ID = process.env.BOLIGHER_MODEL ?? "google/gemma-4-31B-it";
export const model = deepinfra(MODEL_ID);
