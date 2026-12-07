import { collect } from '../server/collect.mjs';
import { validateScene } from '../server/jobs.mjs';
import { createXhs } from '../server/xhs.mjs';

const [festival, recipient, budget] = process.argv.slice(2);
try {
  const scene = validateScene({ festival, recipient, budget: Number(budget) });
  const sample = await collect(scene, createXhs(), (_, message) => console.error(message), { sampleLimit: 3 });
  const { notes, ...scope } = sample;
  console.log(JSON.stringify({
    ...scope,
    notes: notes.map(note => ({
      id: note.id, url: note.url, title: note.title, bodyLength: note.body.length,
      commentsRead: note.comments.length, commentStatus: note.commentStatus, collectedAt: note.collectedAt
    }))
  }, null, 2));
} catch (error) {
  console.error(error.code || error.name, error.message);
  process.exitCode = 1;
}
