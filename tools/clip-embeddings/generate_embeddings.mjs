// Run once on a PC (not on mypi): node generate_embeddings.mjs   (after "npm install" in this folder)
// It turns the sentences below into CLIP text embeddings and writes them to server/src/documents/prompts.json, which the server
// reads at start-up. The text half of CLIP is never loaded on mypi: only these finished numbers are.
//
// A photo is a document when it is clearly closer to the best POSITIVE sentence than to the best NEGATIVE one (documents/classify.js).
// Change the sentences, run this again, then clear assets.document_score so the "Find documents" job looks at every photo again.
import fs from 'node:fs';
import { AutoTokenizer, CLIPTextModelWithProjection } from '@huggingface/transformers';

const MODEL = 'Xenova/clip-vit-base-patch32';
// The text half is run at full precision (fp32). The server's image half is the quantized one; measured on 223 of the library's photos,
// fp32 text embeddings kept more real documents than the quantized (q8) text ones at the same strictness.
const TEXT_PRECISION = 'fp32';
const OUTPUT = new URL('../../server/src/documents/prompts.json', import.meta.url);

const POSITIVE = [
  'a scanned paper document with printed text',
  'a close-up photo of a paper receipt or invoice',
  "an official ID card, passport, or driver's license",
  'a page of printed text, form, or letter',
  'a screenshot of a document or text message',
];
const NEGATIVE = [
  'a regular photo of people, friends, or family',
  'an outdoor landscape, nature, street, or building',
  'an indoor room, furniture, wall, or floor',
  'a photo of food, a meal, or drinks on a table',
  'a selfie or portrait of a person',
  'an everyday object, product, or pet',
  'a book cover, poster, or street sign',
];

const tokenizer = await AutoTokenizer.from_pretrained(MODEL);
const model = await CLIPTextModelWithProjection.from_pretrained(MODEL, { dtype: TEXT_PRECISION });

/** One sentence as a unit-length (L2-normalised) 512-number vector. */
async function embed(text) {
  const inputs = tokenizer(text, { padding: 'max_length', truncation: true, max_length: 77 });
  const { text_embeds } = await model(inputs);
  const vector = Array.from(text_embeds.data);
  const norm = Math.hypot(...vector);
  return vector.map((x) => Math.round((x / norm) * 1e7) / 1e7);
}
const section = async (prompts) => ({ prompts, embeddings: await Promise.all(prompts.map(embed)) });

const result = { model: MODEL, textPrecision: TEXT_PRECISION, document: await section(POSITIVE), other: await section(NEGATIVE) };
fs.writeFileSync(OUTPUT, `${JSON.stringify(result)}\n`);
console.log(`Wrote ${POSITIVE.length} document and ${NEGATIVE.length} other sentences (${result.document.embeddings[0].length} numbers each) to server/src/documents/prompts.json`);
