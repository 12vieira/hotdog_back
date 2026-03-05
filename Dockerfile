FROM node:20-alpine

WORKDIR /app

# Install dependencies first (includes sequelize-cli for migrations)
COPY package*.json ./
COPY .sequelizerc ./
RUN npm install --production=false

# Copy rest of the source
COPY . .

ENV NODE_ENV=production \
	PORT=4000

EXPOSE 4000

# Run migrations before starting the server
CMD ["sh", "-c", "npm run db:migrate && npm start"]