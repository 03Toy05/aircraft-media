import {it,expect} from "vitest";
import {parseAircraftCard} from "../src/domain/card";
it("separates compact Toy identity, years, seat count and photo view",()=>{
 expect(parseAircraftCard("Ambernet B652Q Gulfstream G450 YOM 2006 YOR 2020 13 seats interior")).toMatchObject({
 operator:"Ambernet",tail:"B652Q",aircraft:"Gulfstream G450",yom:2006,yor:2020,capacity:13,photoView:"cabin",problems:[],unrecognised:[]});
 expect(parseAircraftCard("Lily Jet B-7699 Global Express XRS 13 seats exterior")).toMatchObject({operator:"Lily Jet",tail:"B-7699",aircraft:"Global Express XRS",capacity:13,photoView:"exterior"});
 expect(parseAircraftCard("Capacity: 13 or 14 interior").capacity).toBeUndefined();
 expect(parseAircraftCard("Notes: check B652Q Gulfstream G450").operator).toBeUndefined();
});
