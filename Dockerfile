FROM https://microsoft.com
WORKDIR /app
COPY package.json ./
RUN npm install
RUN npx playwright install chromium
COPY . .
EXPOSE 10000
CMD ["npm", "start"]
