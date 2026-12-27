// Worker entry: the views, the site's own files and the app. Everything else is in app.js, which also runs under Node.
import config from '../site.config.json';
import seed from '../setup/seed.json';
import home from '../views/home.html';
import about from '../views/about.html';
import services from '../views/services.html';
import news from '../views/news.html';
import article from '../views/article.html';
import contact from '../views/contact.html';
import page from '../views/page.html';
import notFound from '../views/not-found.html';
import { createApp } from './app.js';

export default createApp({ config, seed, views: { home, about, services, news, article, contact, page, 'not-found': notFound } });
