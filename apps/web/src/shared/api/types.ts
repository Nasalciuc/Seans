import type { components } from './schema.gen';

type Schemas = components['schemas'];

export type Film = Schemas['Film'];
export type FilmDetails = Schemas['FilmDetails'];
export type FilmPage = Schemas['FilmPage'];
export type Genre = Schemas['GenreCount'];
export type Review = Schemas['Review'];
export type ReviewPage = Schemas['ReviewPage'];
export type Me = Schemas['Me'];
export type MyFilmState = Schemas['MyFilmState'];
export type SessionList = Schemas['SessionList'];
