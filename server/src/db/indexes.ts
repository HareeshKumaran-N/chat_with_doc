import { MongoClient } from 'mongodb';
import { databaseEnv, readEnv } from '../env.ts';
import { collectionIndexes } from './models.ts';

try
{
  const env = readEnv(databaseEnv);

  const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000 });

  try
  {
    const db = client.db(env.MONGODB_DB);

    for (const [collection, indexes] of Object.entries(collectionIndexes))
    {
      await db.collection(collection).createIndexes(indexes);
    }

    console.log('ViralLens MongoDB indexes are ready.');
  }
  finally
  {
    await client.close();
  }
}
catch (error)
{
  console.error(error instanceof Error && error.message.startsWith('Missing or invalid environment variables:')
    ? error.message : 'Could not initialize MongoDB indexes.');

  process.exitCode = 1;
}
