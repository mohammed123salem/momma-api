import { createApp } from './app.js';
import { auth, db, messaging } from './firebase.js';

const port = Number(process.env.PORT ?? 3000);

createApp({ db, auth, messaging }).listen(port, (error) => {
  if (error) throw error;
  console.log(`Momma API is running on http://localhost:${port}`);
});
