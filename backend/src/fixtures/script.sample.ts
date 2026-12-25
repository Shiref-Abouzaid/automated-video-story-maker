/**
 * Original, fictional Egyptian-colloquial test script for the vertical-slice pipeline.
 * Not a real historical claim — used only to exercise voice/timing/assembly without
 * depending on a researched, approved episode. Second-person narration per the style guide.
 */
export const SAMPLE_SCRIPT_TITLE = "فيلم تجريبي: الصياد اللي تاه في الضباب";

export const SAMPLE_SCRIPT_SEGMENTS: { canonical: string; speech: string }[] = [
  {
    canonical: "إنت صاحي من الفجر، والمركب بتتحرك هادي في وسط البحر.",
    speech: "إنت صاحي من الفجر، والمركب بتتحرك هادي في وسط البحر.",
  },
  {
    canonical: "بتبص حواليك فجأة تلاقي الضباب غطى كل حاجة، ومش قادر تشوف الشط خالص.",
    speech: "بتبص حواليك فجأة تلاقي الضباب غطى كل حاجة، ومش قادر تشوف الشط خالص.",
  },
  {
    canonical: "قلبك بيدق بسرعة، وإنت بتحاول تفتكر اتجاه الشط من صوت الموج بس.",
    speech: "قلبك بيدق بسرعة، وإنت بتحاول تفتكر اتجاه الشط من صوت الموج بس.",
  },
  {
    canonical: "بعد ساعة طويلة، بتسمع صوت موتور مركب تانية جايه تدور عليك.",
    speech: "بعد ساعة طويلة، بتسمع صوت موتور مركب تانية جايه تدور عليك.",
  },
];

export function sampleFullText(): string {
  return SAMPLE_SCRIPT_SEGMENTS.map((s) => s.speech).join(" ");
}
