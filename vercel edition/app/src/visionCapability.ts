export type ImageCapability = "yes" | "no" | "unknown";

export function imageCapability(model: string): ImageCapability {
  const name = model.toLowerCase().replace(/^models\//, "");
  if (/(?:-tts|transcribe|embedding|native-audio|live|lyria|robotics|deep-research)/i.test(name)) return "no";
  if (/(gpt-4o|gpt-4\.1|gpt-5|gemini-(1\.5|2|2\.5|3|4)|gemma-[34]|claude-(3|4)|qwen[^/]*-vl|qwen-vl|llava|pixtral|ministral-3|llama-3\.2-(11b|90b)-vision|llama-4|molmo|internvl)/i.test(name)) return "yes";
  if (/^(gpt-3\.5|deepseek-(chat|reasoner)|llama-3(?:\.1|\.3)?(?:-|$)|gemma-2(?:-|$)|qwen(?:2(?:\.5)?|3)?(?:-|$))/.test(name)) return "no";
  return "unknown";
}
