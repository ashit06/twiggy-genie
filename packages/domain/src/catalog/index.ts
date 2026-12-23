// CatalogService: in-memory catalogue, search, menu, ETA (LLD 3, 5). Owner: lane B.
export { createCatalogService, type CatalogDeps, type RealCatalogService } from './service';
export { catalogDataFromDataset, loadCatalogData, type CatalogData } from './data';
export { cartEta, computeEta, haversineKm, travelMinutes, type LatLng } from './geo';
export { baseDishName, parseQuery, type ParsedQuery } from './text';
