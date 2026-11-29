import { createDataSource } from "./data-source.js";

/** Instance utilisée uniquement par la CLI TypeORM (npm run migration:*). Seul DATABASE_PATH est nécessaire. */
export default createDataSource(process.env.DATABASE_PATH ?? "./data/evo.db");
