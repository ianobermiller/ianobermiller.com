import type {VercelRequest, VercelResponse} from '@vercel/node';
import * as cheerio from 'cheerio';
import {FormData} from 'formdata-node';
import ical from 'ical-generator';
import fetch, {BodyInit} from 'node-fetch';

const BASE_URL = 'https://residents.nocatee.com';
const ALL_DAY_THRESHOLD_MS = 48 * 60 * 60 * 1000;

export default async function main(
  request: VercelRequest,
  response: VercelResponse,
) {
  const today = new Date();
  const year = today.getFullYear();
  const month = today.getMonth() + 1;
  const day = today.getDate();
  const form = new FormData();
  form.set('ctl00$content$from_date', `${month}/${day}/${year}`);
  form.set('ctl00$content$to_date', `${month}/${day}/${year + 1}`);

  const [calendarHtml, calendarHTMLWithJson] = await Promise.all(
    [
      fetch(`${BASE_URL}/events?category_no=5116`, {
        method: 'POST',
        body: form as BodyInit,
      }),
      fetch(`${BASE_URL}/events?category_no=5116&type=calendar`),
    ].map(f => f.then(res => res.text())),
  );

  const eventsJson = calendarHTMLWithJson.match(/events:(.*),/)?.[1];
  if (!eventsJson) {
    throw new Error('Could not find events json');
  }

  const jsonEvents = JSON.parse(eventsJson);

  const $ = cheerio.load(calendarHtml);
  const htmlEvents = $('.eventBlock');

  const calendar = ical({
    name: 'Nocatee Events',
    timezone: 'America/New_York',
    source: 'https://www.nocatee.com/events',
  });

  for (const htmlEvent of htmlEvents) {
    if (htmlEvent.type !== 'tag') continue;

    const id = htmlEvent.attribs.id.split('-')[1];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jsonEvent = jsonEvents.find((e: any) => e.id === id);
    if (!jsonEvent) continue;

    const description = $('a + .txt', htmlEvent).text().trim();
    const venue = $('.event-venue-text', htmlEvent).text().trim();
    let address = $('.event-location-text', htmlEvent).text().trim();
    if (address.startsWith(venue)) {
      address = address.slice(venue.length).trim();
    }

    const url = BASE_URL + jsonEvent.url;
    const isAllDay =
      new Date(jsonEvent.end).getTime() - new Date(jsonEvent.start).getTime() >
      ALL_DAY_THRESHOLD_MS;
    const allDayEnd = new Date(`${jsonEvent.end.slice(0, 10)}T00:00:00`);
    // ICS all-day end dates are exclusive; include the final event day.
    allDayEnd.setDate(allDayEnd.getDate() + 1);

    calendar.createEvent({
      id,
      start: isAllDay
        ? `${jsonEvent.start.slice(0, 10)}T00:00:00`
        : jsonEvent.start,
      end: isAllDay ? allDayEnd : jsonEvent.end,
      allDay: isAllDay,
      summary: jsonEvent.title,
      url,
      location: {
        title: venue,
        address,
      },
      description: `${description}\n\n${url}`,
    });
  }

  response.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  response.setHeader(
    'Cache-Control',
    'public, max-age=0, s-maxage=3600, stale-while-revalidate=3600',
  );
  response.setHeader(
    'Content-Disposition',
    'attachment; filename="nocatee-events.ics"',
  );
  response.status(200).send(calendar.toString());
}
