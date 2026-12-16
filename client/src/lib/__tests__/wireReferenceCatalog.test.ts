import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  CATALOG,
  PARSED_CATALOG,
  lookupCatalog,
  parseCatalogEntry,
} from "../wireReference";
import { parseOdsBytes } from "../inventoryComparison";
import { wireCatalogIdentity } from "../../../../shared/wire-catalog-identity";

// All 475 rows from Master_Reel_Additions_to_My_Database_(12.07.2026) as [vendor, catalog, reelLength].
const MASTER_REEL_SPREADSHEET_ROWS: ReadonlyArray<readonly [string, string, number]> = [["COP","BARE20ST1000",1000],["COP","BARE2S0L500",500],["COP","BARE40ST1000",1000],["COP","BARE40ST500",500],["COP","BARE4S0L1000",1000],["COP","BARE4S0L200",200],["COP","BARE6S0L1000",1000],["COP","BARE6S0L315",315],["COP","BARE8S0L500",500],["COP","RX102WG1000",1000],["COP","RX102WG250",250],["COP","RX102WG2500",2500],["COP","RX103WG1000",1000],["COP","RX103WG250",250],["COP","RX103WG2500",2500],["COP","RX103WG500",500],["COP","RX1222WG250",250],["COP","RX122WG1000",1000],["COP","RX122WG250",250],["COP","RX123WG1000",1000],["COP","RX123WG250",250],["COP","RX142WG1000",1000],["COP","RX142WG250",250],["COP","RX143WG1000",1000],["COP","RX143WG250",250],["COP","RX43WG125",125],["COP","RX43WG500",500],["COP","RX62WG1000",1000],["COP","RX62WG125",125],["COP","RX62WG2500",2500],["COP","RX62WG500",500],["COP","RX63WG1000",1000],["COP","RX63WG125",125],["COP","RX63WG2500",2500],["COP","RX63WG500",500],["COP","RX82WG1000",1000],["COP","RX82WG125",125],["COP","RX82WG2500",2500],["COP","RX82WG500",500],["COP","RX83WG1000",1000],["COP","RX83WG125",125],["COP","RX83WG2500",2500],["COP","RX83WG500",500],["COP","SER20WG500",500],["COP","SER30WG500",500],["COP","SER341000",1000],["COP","SER44461000",1000],["COP","SER4446CU1000",1000],["COP","TC1031000",1000],["COP","TC1041000",1000],["COP","TC1042500",2500],["COP","TC10WG1000",1000],["COP","TC1231000",1000],["COP","TC1241000",1000],["COP","TC1242500",2500],["COP","TC1421000",1000],["COP","TC1431000",1000],["COP","TC1441000",1000],["COP","TC1451000",1000],["COP","TC1641000",1000],["COP","TC203WG1000",1000],["COP","TC203WG500",500],["COP","TC23WG1000",1000],["COP","TC23WG500",500],["COP","TC63WG1000",1000],["COP","TC63WG2500",2500],["COP","TC83WG1000",1000],["COP","TC83WG2500",2500],["COP","TC83WG500",500],["COP","THHN100R5000",5000],["COP","THHN10BK1000",1000],["COP","THHN10BK2500",2500],["COP","THHN10BK5000",5000],["COP","THHN10BL5000",5000],["COP","THHN10BR5000",5000],["COP","THHN10GN5000",5000],["COP","THHN10R5000",5000],["COP","THHN10RD5000",5000],["COP","THHN1BK1000",1000],["COP","THHN1BK2500",2500],["COP","THHN1BK500",500],["COP","THHN1BK5000",5000],["COP","THHN1BL5000",5000],["COP","THHN1BR5000",5000],["COP","THHN1GN5000",5000],["COP","THHN1RD5000",5000],["COP","THHN1WH5000",5000],["COP","THHN1YL5000",5000],["COP","THHN200R5000",5000],["COP","THHN20BK1000",1000],["COP","THHN20BK2500",2500],["COP","THHN20BK500",500],["COP","THHN20BK5000",5000],["COP","THHN20BL2500",2500],["COP","THHN20BL5000",5000],["COP","THHN20BR5000",5000],["COP","THHN20GN2500",2500],["COP","THHN20GN5000",5000],["COP","THHN20R5000",5000],["COP","THHN20WH1000",1000],["COP","THHN20YL2500",2500],["COP","THHN20YL5000",5000],["COP","THHN2500R2500",2500],["COP","THHN250BK1000",1000],["COP","THHN250BK2500",2500],["COP","THHN250BK500",500],["COP","THHN250BL2500",2500],["COP","THHN250BR2500",2500],["COP","THHN250GN2500",2500],["COP","THHN250GY2500",2500],["COP","THHN250RD2500",2500],["COP","THHN250WH2500",2500],["COP","THHN250YL2500",2500],["COP","THHN2BK1000",1000],["COP","THHN2BK2500",2500],["COP","THHN2BK500",500],["COP","THHN2BK5000",5000],["COP","THHN2BL5000",5000],["COP","THHN2BR5000",5000],["COP","THHN2GN1000",1000],["COP","THHN2GN2500",2500],["COP","THHN2RD500",500],["COP","THHN2RD5000",5000],["COP","THHN2WH5000",5000],["COP","THHN2YL5000",5000],["COP","THHN3000R2500",2500],["COP","THHN300BK2500",2500],["COP","THHN300BL2500",2500],["COP","THHN300BR2500",2500],["COP","THHN300GN2500",2500],["COP","THHN300GY2500",2500],["COP","THHN300R5000",5000],["COP","THHN300RD2500",2500],["COP","THHN300WH2500",2500],["COP","THHN300YL2500",2500],["COP","THHN30BK1000",1000],["COP","THHN30BK2500",2500],["COP","THHN30BK500",500],["COP","THHN30BK5000",5000],["COP","THHN30BL2500",2500],["COP","THHN30BL5000",5000],["COP","THHN30BR5000",5000],["COP","THHN30GN2500",2500],["COP","THHN30GN5000",5000],["COP","THHN30GY2500",2500],["COP","THHN30GY5000",5000],["COP","THHN30R5000",5000],["COP","THHN30RD5000",5000],["COP","THHN30WH5000",5000],["COP","THHN30YL5000",5000],["COP","THHN3500R2500",2500],["COP","THHN350BK1000",1000],["COP","THHN350BK2500",2500],["COP","THHN350BK500",500],["COP","THHN350BL2500",2500],["COP","THHN350BR2500",2500],["COP","THHN350GN2500",2500],["COP","THHN350GY2500",2500],["COP","THHN350RD2500",2500],["COP","THHN350WH2500",2500],["COP","THHN350YL2500",2500],["COP","THHN3BK1000",1000],["COP","THHN3BK2500",2500],["COP","THHN3BK500",500],["COP","THHN3BK5000",5000],["COP","THHN3BL5000",5000],["COP","THHN3BR5000",5000],["COP","THHN3GN5000",5000],["COP","THHN3RD5000",5000],["COP","THHN3WH5000",5000],["COP","THHN3YL5000",5000],["COP","THHN4000R2500",2500],["COP","THHN400BK1000",1000],["COP","THHN400BK2500",2500],["COP","THHN400BR2500",2500],["COP","THHN400R5000",5000],["COP","THHN400WH2500",2500],["COP","THHN400YL2500",2500],["COP","THHN40BK1000",1000],["COP","THHN40BK2500",2500],["COP","THHN40BK5000",5000],["COP","THHN40BL5000",5000],["COP","THHN40BR2500",2500],["COP","THHN40BR5000",5000],["COP","THHN40GN2500",2500],["COP","THHN40GY2500",2500],["COP","THHN40R1000",1000],["COP","THHN40R500",500],["COP","THHN40R5000",5000],["COP","THHN40RD5000",5000],["COP","THHN40WH5000",5000],["COP","THHN40YL5000",5000],["COP","THHN4BK1000",1000],["COP","THHN4BK2500",2500],["COP","THHN4BK500",500],["COP","THHN4BK5000",5000],["COP","THHN4BL500",500],["COP","THHN4BR1000",1000],["COP","THHN4BR500",500],["COP","THHN4BR5000",5000],["COP","THHN4GN1000",1000],["COP","THHN4GN2500",2500],["COP","THHN4GN500",500],["COP","THHN4GY5000",5000],["COP","THHN4RD5000",5000],["COP","THHN4WH500",500],["COP","THHN4YL1000",1000],["COP","THHN4YL5000",5000],["COP","THHN5000R2500",2500],["COP","THHN500BK1000",1000],["COP","THHN500BK2500",2500],["COP","THHN500BK500",500],["COP","THHN500BR2500",2500],["COP","THHN500GY2500",2500],["COP","THHN500RD2500",2500],["COP","THHN500WH2500",2500],["COP","THHN500YL2500",2500],["COP","THHN6000R2000",2000],["COP","THHN600BK2000",2000],["COP","THHN600BL2000",2000],["COP","THHN600BR2000",2000],["COP","THHN600GY1000",1000],["COP","THHN600GY2000",2000],["COP","THHN600RD2000",2000],["COP","THHN600WH2000",2000],["COP","THHN600YL2000",2000],["COP","THHN60R1000",1000],["COP","THHN60R500",500],["COP","THHN60R5000",5000],["COP","THHN6BK1000",1000],["COP","THHN6BK2500",2500],["COP","THHN6BK500",500],["COP","THHN6BK5000",5000],["COP","THHN6BL1000",1000],["COP","THHN6BL500",500],["COP","THHN6BL5000",5000],["COP","THHN6BR1000",1000],["COP","THHN6BR500",500],["COP","THHN6BR5000",5000],["COP","THHN6GN1000",1000],["COP","THHN6GN2500",2500],["COP","THHN6GN500",500],["COP","THHN6GN5000",5000],["COP","THHN6GY1000",1000],["COP","THHN6RD1000",1000],["COP","THHN6RD2500",2500],["COP","THHN6RD500",500],["COP","THHN6RD5000",5000],["COP","THHN6WH500",500],["COP","THHN6WH5000",5000],["COP","THHN6YL1000",1000],["COP","THHN6YL500",500],["COP","THHN6YL5000",5000],["COP","THHN80R1000",1000],["COP","THHN80R500",500],["COP","THHN80R5000",5000],["COP","THHN8BK1000",1000],["COP","THHN8BK2500",2500],["COP","THHN8BK500",500],["COP","THHN8BK5000",5000],["COP","THHN8BL2500",2500],["COP","THHN8BL500",500],["COP","THHN8BL5000",5000],["COP","THHN8BR1000",1000],["COP","THHN8BR500",500],["COP","THHN8BR5000",5000],["COP","THHN8GN1000",1000],["COP","THHN8GN2500",2500],["COP","THHN8GN500",500],["COP","THHN8GN5000",5000],["COP","THHN8GY500",500],["COP","THHN8PK1000",1000],["COP","THHN8RD2500",2500],["COP","THHN8RD500",500],["COP","THHN8RD5000",5000],["COP","THHN8WH1000",1000],["COP","THHN8WH500",500],["COP","THHN8WH5000",5000],["COP","THHN8YL1000",1000],["COP","THHN8YL500",500],["COP","THHN8YL5000",5000],["COP","UF102WG250",250],["COP","UF103WG250",250],["COP","UF122WG1000",1000],["COP","UF122WG250",250],["COP","UF123WG250",250],["COP","UF142WG250",250],["COP","UF143WG250",250],["COP","UF82WG500",500],["COP","XHHW10ST0R500",500],["COP","XHHW10STBK500",500],["COP","XHHW10STBR500",500],["COP","XHHW10STGN500",500],["COP","XHHW10STWH500",500],["COP","XHHW10STYL500",500],["COP","XHHW12ST0R500",500],["COP","XHHW12STBK500",500],["COP","XHHW12STBL500",500],["COP","XHHW12STBR500",500],["COP","XHHW12STGN500",500],["COP","XHHW12STRD500",500],["COP","XHHW12STWH500",500],["COP","XHHW14STBK500",500],["COP","XHHW14STRD500",500],["COP","XHHW3500R2500",2500],["ALU","4TRIPLEX1500",1500],["ALU","4TRIPLEX500",500],["ALU","6TRIPLEX500",500],["ALU","MHF40402041000",1000],["ALU","SER101000",1000],["ALU","SER11131000",1000],["ALU","SER13WG1000",1000],["ALU","SER201000",1000],["ALU","SER20WG1000",1000],["ALU","SER22241000",1000],["ALU","SER401000",1000],["ALU","SER40500",500],["ALU","SER44461000",1000],["ALU","THHN1GN2500",2500],["ALU","THHN400BR2500",2500],["ALU","URD101000",1000],["ALU","URD201000",1000],["ALU","URD21000",1000],["ALU","URD2221000",1000],["ALU","URD22241000",1000],["ALU","URD2501000",1000],["ALU","URD401000",1000],["ALU","URD40402041000",1000],["ALU","URD404040201500",1500],["ALU","URD40500",500],["ALU","URD41000",1000],["ALU","XHHW100R5000",5000],["ALU","XHHW10BK1000",1000],["ALU","XHHW10BK5000",5000],["ALU","XHHW10BR5000",5000],["ALU","XHHW10GY2500",2500],["ALU","XHHW1BK5000",5000],["ALU","XHHW1GN2500",2500],["ALU","XHHW20BK1000",1000],["ALU","XHHW20BK5000",5000],["ALU","XHHW20GN2500",2500],["ALU","XHHW20GN5000",5000],["ALU","XHHW2500R2500",2500],["ALU","XHHW250BK1000",1000],["ALU","XHHW250BK2500",2500],["ALU","XHHW250BK5000",5000],["ALU","XHHW250BL2500",2500],["ALU","XHHW250BR2500",2500],["ALU","XHHW250GN2500",2500],["ALU","XHHW250GY2500",2500],["ALU","XHHW250RD2500",2500],["ALU","XHHW250WH2500",2500],["ALU","XHHW250YL2500",2500],["ALU","XHHW2BK5000",5000],["ALU","XHHW2GN2500",2500],["ALU","XHHW3000R2500",2500],["ALU","XHHW300BK2500",2500],["ALU","XHHW300BR2500",2500],["ALU","XHHW300GY2500",2500],["ALU","XHHW300R5000",5000],["ALU","XHHW300RD2500",2500],["ALU","XHHW300WH2500",2500],["ALU","XHHW300YL2500",2500],["ALU","XHHW30BK5000",5000],["ALU","XHHW30BR5000",5000],["ALU","XHHW30GN2500",2500],["ALU","XHHW30GY5000",5000],["ALU","XHHW30RD5000",5000],["ALU","XHHW30YL5000",5000],["ALU","XHHW3500R2500",2500],["ALU","XHHW350BK1000",1000],["ALU","XHHW350BK2500",2500],["ALU","XHHW350BK5000",5000],["ALU","XHHW350BL2500",2500],["ALU","XHHW350BR2500",2500],["ALU","XHHW350GY2500",2500],["ALU","XHHW350RD2500",2500],["ALU","XHHW350WH2500",2500],["ALU","XHHW350YL2500",2500],["ALU","XHHW4000R2500",2500],["ALU","XHHW400BK2500",2500],["ALU","XHHW400BL2500",2500],["ALU","XHHW400BR2500",2500],["ALU","XHHW400GY2500",2500],["ALU","XHHW400R5000",5000],["ALU","XHHW400RD2500",2500],["ALU","XHHW400WH2500",2500],["ALU","XHHW400YL2500",2500],["ALU","XHHW40BK1000",1000],["ALU","XHHW40BL5000",5000],["ALU","XHHW40BR5000",5000],["ALU","XHHW40GN2500",2500],["ALU","XHHW40GY5000",5000],["ALU","XHHW40WH5000",5000],["ALU","XHHW40YL5000",5000],["ALU","XHHW4BK5000",5000],["ALU","XHHW4GN2500",2500],["ALU","XHHW5000R2500",2500],["ALU","XHHW500BK1000",1000],["ALU","XHHW500BK2500",2500],["ALU","XHHW500BL2500",2500],["ALU","XHHW500BR2500",2500],["ALU","XHHW500GY2500",2500],["ALU","XHHW500RD2500",2500],["ALU","XHHW500WH2500",2500],["ALU","XHHW500YL2500",2500],["ALU","XHHW61000",1000],["ALU","XHHW6000R2500",2500],["ALU","XHHW600BK1000",1000],["ALU","XHHW600BK2500",2500],["ALU","XHHW600BL2500",2500],["ALU","XHHW600BR2000",2000],["ALU","XHHW600BR2500",2500],["ALU","XHHW600GY2500",2500],["ALU","XHHW600RD2500",2500],["ALU","XHHW600WH2500",2500],["ALU","XHHW600YL2000",2000],["ALU","XHHW600YL2500",2500],["ALU","XHHW6BK1000",1000],["ALU","XHHW7500R2500",2500],["ALU","XHHW7500R500",500],["ALU","XHHW750BK2500",2500],["ALU","XHHW750BL2500",2500],["ALU","XHHW750BR2500",2500],["ALU","XHHW750GY2500",2500],["ALU","XHHW750RD2500",2500],["ALU","XHHW750WH2500",2500],["ALU","XHHW750YL2500",2500],["COR","S00W103BK1000",1000],["COR","S00W103BK250",250],["COR","S00W103BK500",500],["COR","S00W104BK1000",1000],["COR","S00W104BK250",250],["COR","S00W104BK500",500],["COR","S00W123BK1000",1000],["COR","S00W123BK250",250],["COR","S00W123BK500",500],["COR","S00W124BK1000",1000],["COR","S00W124BK250",250],["COR","S00W124BK500",500],["COR","S00W143BK250",250],["COR","S00W143BK500",500],["COR","S00W144BK1000",1000],["COR","S00W144BK250",250],["COR","S00W163BK250",250],["COR","S00W164BK250",250],["COR","S00W183BK250",250],["COR","S00W44BK250",250],["COR","S00W63BK250",250],["COR","S00W64BK1000",1000],["COR","S00W64BK250",250],["COR","S00W64BK500",500],["COR","S00W83BK250",250],["COR","S00W84BK1000",1000],["COR","S00W84BK250",250],["COR","S00W84BK500",500],["COR","SE00W104BK250",250],["COR","SE00W104BK500",500],["COR","SE00W123BK1000",1000],["COR","SE00W123BK250",250],["COR","SE00W124BK1000",1000],["COR","SE00W124BK250",250],["COR","SE00W143BK500",500],["COR","SE00W63BK250",250],["COR","SE00W83BK250",250],["COR","SE00W84BK250",250],["COR","SJ00W123BK250",250],["COR","SJ00W164BK250",250],["COR","SJ162BK250",250],["COR","SJE00W164BK250",250],["COR","SJEW123BK250",250],["COR","SJEW124BK250",250],["COR","SJEW143BK250",250],["COR","SJEW144BK250",250],["COR","SJEW163BK250",250]];

// All 52 letter-O variants added for missing digit-zero spreadsheet codes.
const LETTER_O_VARIANTS: ReadonlyArray<readonly [string, string, number]> = [["COP","BARE2SOL500",500],["COP","BARE4SOL1000",1000],["COP","BARE4SOL200",200],["COP","BARE6SOL1000",1000],["COP","BARE6SOL315",315],["COP","BARE8SOL500",500],["COP","XHHW10STOR500",500],["COP","XHHW12STOR500",500],["COP","XHHW350OR2500",2500],["ALU","XHHW10OR5000",5000],["ALU","XHHW30OR5000",5000],["COR","SOOW103BK1000",1000],["COR","SOOW103BK250",250],["COR","SOOW103BK500",500],["COR","SOOW104BK1000",1000],["COR","SOOW104BK250",250],["COR","SOOW104BK500",500],["COR","SOOW123BK1000",1000],["COR","SOOW123BK250",250],["COR","SOOW123BK500",500],["COR","SOOW124BK1000",1000],["COR","SOOW124BK250",250],["COR","SOOW124BK500",500],["COR","SOOW143BK250",250],["COR","SOOW143BK500",500],["COR","SOOW144BK1000",1000],["COR","SOOW144BK250",250],["COR","SOOW163BK250",250],["COR","SOOW164BK250",250],["COR","SOOW183BK250",250],["COR","SOOW44BK250",250],["COR","SOOW63BK250",250],["COR","SOOW64BK1000",1000],["COR","SOOW64BK250",250],["COR","SOOW64BK500",500],["COR","SOOW83BK250",250],["COR","SOOW84BK1000",1000],["COR","SOOW84BK250",250],["COR","SOOW84BK500",500],["COR","SEOOW104BK250",250],["COR","SEOOW104BK500",500],["COR","SEOOW123BK1000",1000],["COR","SEOOW123BK250",250],["COR","SEOOW124BK1000",1000],["COR","SEOOW124BK250",250],["COR","SEOOW143BK500",500],["COR","SEOOW63BK250",250],["COR","SEOOW83BK250",250],["COR","SEOOW84BK250",250],["COR","SJOOW123BK250",250],["COR","SJOOW164BK250",250],["COR","SJEOOW164BK250",250]];

// Pre-existing SER entries whose original descriptions end with ALUMINUM/COPPER (intentionally left unchanged).
const PREEXISTING_UNPARSED_SER_IDENTITIES = new Set([
  "ALU|SER201000",
  "ALU|SER44461000",
  "COP|SER20WG500",
  "COP|SER341000",
  "COP|SER44461000",
  "COP|SER4446CU1000",
]);

const REQUESTED_CATALOG_CODES = new Set(
  fs.readFileSync(
    path.resolve(process.cwd(), "attached_assets/wire-catalog-names-aisles-11-12_1797383291309.txt"),
    "utf8",
  )
    .split(/\r?\n/)
    .map((code) => code.trim())
    .filter(Boolean),
);

describe("built-in wire catalog integrity", () => {
  it("contains zero duplicate vendor/catalog identities", () => {
    const seen = new Set<string>();
    const duplicates: string[] = [];
    for (const entry of CATALOG) {
      const id = wireCatalogIdentity(entry);
      if (seen.has(id)) duplicates.push(id);
      seen.add(id);
    }
    assert.deepEqual(duplicates, [], "built-in CATALOG must not contain duplicate vendor/catalog identities");
    assert.equal(PARSED_CATALOG.length, CATALOG.length);
  });

  it("excludes the exact requested codes without matching unmatched codes fuzzily", () => {
    assert.equal(REQUESTED_CATALOG_CODES.size, 276);

    const exactMatches = new Set(
      MASTER_REEL_SPREADSHEET_ROWS
        .map(([, catalog]) => catalog)
        .filter((catalog) => REQUESTED_CATALOG_CODES.has(catalog)),
    );
    const unmatchedCodes = [...REQUESTED_CATALOG_CODES].filter((catalog) => !exactMatches.has(catalog));

    assert.equal(exactMatches.size, 107, "expected 107 exact built-in catalog-code matches");
    assert.equal(unmatchedCodes.length, 169, "report all supplied codes with no exact match");
    assert.equal(CATALOG.length, 1042, "remove only the 107 exact matches from the original catalog");

    for (const catalog of REQUESTED_CATALOG_CODES) {
      assert.ok(!CATALOG.some((entry) => entry.catalog === catalog), `${catalog} must be absent from CATALOG`);
      assert.ok(!PARSED_CATALOG.some((entry) => entry.catalog === catalog), `${catalog} must be absent from PARSED_CATALOG`);
      assert.ok(
        !lookupCatalog(catalog).some((entry) => entry.catalog === catalog),
        `${catalog} must not be returned by lookupCatalog`,
      );
    }

    for (const catalog of unmatchedCodes) {
      assert.ok(!exactMatches.has(catalog), `${catalog} must remain classified as unmatched`);
    }

    for (const [vendor, catalog] of [
      ["COP", "BARE20ST1000"],
      ["COR", "SEOOW123BK250"],
      ["COP", "RX103WG2500"],
    ]) {
      const exactHit = lookupCatalog(catalog).find((entry) => entry.vendor === vendor && entry.catalog === catalog);
      assert.ok(exactHit, `retained ${vendor}|${catalog} must still resolve`);
    }
  });

  it("prefers explicit reelLength over description parsing while keeping description fallback", () => {
    const withExplicit = parseCatalogEntry({
      vendor: "COR",
      catalog: "S00W103BK250",
      description: "10/3 Soow 600V Black Cord 250' Reel",
      reelLength: 250,
    });
    assert.equal(withExplicit.footage, 250);
    assert.equal(withExplicit.wireType, "SOOW");
    assert.equal(withExplicit.color, "BK");

    const withFallback = parseCatalogEntry({
      vendor: "COP",
      catalog: "THHN12BK500",
      description: "THHN 12 BLACK 500'",
    });
    assert.equal(withFallback.footage, 500);
    assert.equal(withFallback.wireType, "THHN");
    assert.equal(withFallback.color, "BK");
  });

  it("recognizes all portable cord wire types including digit-zero prefixes", () => {
    const cases: Array<[string, string, string]> = [
      ["COR", "S00W103BK1000", "SOOW"],
      ["COR", "SOOW103BK1000", "SOOW"],
      ["COR", "SEOOW104BK250", "SEOOW"],
      ["COR", "SJ00W123BK250", "SJOOW"],
      ["COR", "SJOOW123BK250", "SJOOW"],
      ["COR", "SJE00W164BK250", "SJEOOW"],
      ["COR", "SJEOOW164BK250", "SJEOOW"],
      ["COR", "SJ162BK250", "SJ"],
    ];
    for (const [vendor, catalog, expectedType] of cases) {
      const entry = PARSED_CATALOG.find(
        (e) => wireCatalogIdentity(e) === wireCatalogIdentity({ vendor, catalog }),
      );
      assert.ok(entry, `expected ${vendor}|${catalog} in PARSED_CATALOG`);
      assert.equal(entry.wireType, expectedType, `expected ${catalog} wireType to be ${expectedType}`);
    }
  });
});

describe("Master Reel spreadsheet coverage and lookup", () => {
  it("resolves all retained Master Reel spreadsheet rows with expected reel lengths", () => {
    assert.equal(MASTER_REEL_SPREADSHEET_ROWS.length, 475);
    const byId = new Map(PARSED_CATALOG.map((e) => [wireCatalogIdentity(e), e]));
    const retainedRows = MASTER_REEL_SPREADSHEET_ROWS.filter(
      ([, catalog]) => !REQUESTED_CATALOG_CODES.has(catalog),
    );
    assert.equal(retainedRows.length, 368);

    for (const [vendor, catalog, expectedLength] of retainedRows) {
      const id = wireCatalogIdentity({ vendor, catalog });
      const entry = byId.get(id);
      assert.ok(entry, `missing spreadsheet entry ${id} from PARSED_CATALOG`);
      if (PREEXISTING_UNPARSED_SER_IDENTITIES.has(id)) {
        assert.equal(entry.footage, undefined, `pre-existing ${id} should remain unchanged`);
      } else {
        assert.equal(
          entry.footage,
          expectedLength,
          `expected ${id} footage to be ${expectedLength}, got ${entry.footage}`,
        );
      }
    }
  });

  it("includes all 52 letter-O variants with exact spreadsheet reel lengths", () => {
    assert.equal(LETTER_O_VARIANTS.length, 52);
    const byId = new Map(PARSED_CATALOG.map((e) => [wireCatalogIdentity(e), e]));

    for (const [vendor, catalog, expectedLength] of LETTER_O_VARIANTS) {
      const id = wireCatalogIdentity({ vendor, catalog });
      const entry = byId.get(id);
      assert.ok(entry, `missing letter-O variant ${id} from PARSED_CATALOG`);
      assert.equal(entry.footage, expectedLength, `expected ${id} footage to be ${expectedLength}`);
    }
  });

  it("matches local Master Reel ODS attachment when present on disk", async () => {
    const odsPath = path.resolve(
      process.cwd(),
      "attached_assets/Master_Reel_Additions_to_My_Database_(12.07.2026)_1796925753370.ods",
    );
    if (!fs.existsSync(odsPath)) return;

    const bytes = new Uint8Array(fs.readFileSync(odsPath));
    const parsedRows = await parseOdsBytes(bytes);
    const dataRows = parsedRows
      .slice(1)
      .filter((r) => r.some((cell) => cell.trim() !== ""))
      .map((r) => [r[1].trim(), r[0].trim(), Number(r[3].trim())] as const);

    assert.equal(dataRows.length, MASTER_REEL_SPREADSHEET_ROWS.length);
    assert.deepEqual(dataRows, MASTER_REEL_SPREADSHEET_ROWS);
  });

  it("resolves both digit-zero and letter-O codes via lookupCatalog", () => {
    const pairs: Array<[string, string, string, number]> = [
      ["COR", "S00W103BK1000", "SOOW103BK1000", 1000],
      ["COR", "SJ00W123BK250", "SJOOW123BK250", 250],
      ["COR", "SJE00W164BK250", "SJEOOW164BK250", 250],
      ["COP", "BARE4S0L200", "BARE4SOL200", 200],
      ["COP", "THHN100R5000", "THHN10OR5000", 5000],
      ["ALU", "XHHW100R5000", "XHHW10OR5000", 5000],
    ];

    for (const [vendor, zeroCode, letterOCode, expectedFootage] of pairs) {
      const zeroMatches = lookupCatalog(zeroCode);
      assert.ok(zeroMatches.length > 0, `lookupCatalog(${zeroCode}) should return matches`);
      const zeroHit = zeroMatches.find((m) => m.catalog === zeroCode && m.vendor === vendor);
      assert.ok(zeroHit, `lookupCatalog(${zeroCode}) should include exact match for ${vendor}`);
      assert.equal(zeroHit.footage, expectedFootage);

      const letterOMatches = lookupCatalog(letterOCode);
      assert.ok(letterOMatches.length > 0, `lookupCatalog(${letterOCode}) should return matches`);
      const letterOHit = letterOMatches.find((m) => m.catalog === letterOCode && m.vendor === vendor);
      assert.ok(letterOHit, `lookupCatalog(${letterOCode}) should include exact match for ${vendor}`);
      assert.equal(letterOHit.footage, expectedFootage);
    }
  });

  it("parses accurate wireSize and color on verbose-description and digit-zero Master Reel entries", () => {
    const byId = new Map(PARSED_CATALOG.map((e) => [wireCatalogIdentity(e), e]));
    const cases: Array<[string, string, string, string, string | undefined, number]> = [
      ["COP", "RX122WG250", "RX", "12/2", undefined, 250],
      ["COP", "THHN100R5000", "THHN", "1/0", "OR", 5000],
      ["COP", "THHN10R5000", "THHN", "1", "OR", 5000],
      ["COP", "THHN20R5000", "THHN", "2", "OR", 5000],
      ["COP", "THHN3000R2500", "THHN", "300", "OR", 2500],
      ["COP", "THHN300R5000", "THHN", "3/0", "OR", 5000],
      ["COP", "THHN80R5000", "THHN", "8", "OR", 5000],
      ["COR", "SEOOW104BK250", "SEOOW", "10/4", "BK", 250],
      ["COR", "SJ00W123BK250", "SJOOW", "12/3", "BK", 250],
      ["COR", "SJOOW123BK250", "SJOOW", "12/3", "BK", 250],
      ["ALU", "SER11131000", "SER", "1", "GY", 1000],
      ["ALU", "URD2221000", "URD", "2", "YL", 1000],
      ["ALU", "URD40402041000", "URD", "4/0", undefined, 1000],
      ["COP", "XHHW10STOR500", "XHHW", "10", "OR", 500],
      ["COP", "BARE4S0L200", "BARE", "4", undefined, 200],
      ["COP", "BARE4SOL200", "BARE", "4", undefined, 200],
    ];

    for (const [vendor, catalog, wireType, wireSize, color, footage] of cases) {
      const id = wireCatalogIdentity({ vendor, catalog });
      const entry = byId.get(id);
      assert.ok(entry, `expected ${id} in PARSED_CATALOG`);
      assert.equal(entry.wireType, wireType, `${id} wireType`);
      assert.equal(entry.wireSize, wireSize, `${id} wireSize`);
      assert.equal(entry.color, color, `${id} color`);
      assert.equal(entry.footage, footage, `${id} footage`);
    }
  });

  it("strips digit-zero 0R color suffix before extracting gauge in catalog-code fallback", () => {
    const fallbackCases: Array<[string, string, string]> = [
      ["THHN100R5000", "1/0", "OR"],
      ["THHN20R5000", "2", "OR"],
      ["THHN3000R2500", "300", "OR"],
      ["THHN300R5000", "3/0", "OR"],
      ["THHN80R5000", "8", "OR"],
      ["SE00W104BK250", "10/4", "BK"],
    ];

    for (const [catalog, expectedSize, expectedColor] of fallbackCases) {
      const parsed = parseCatalogEntry({
        vendor: "COP",
        catalog,
        description: "Copper Conductor Thermoplastic Insulation",
        reelLength: 500,
      });
      assert.equal(parsed.wireSize, expectedSize, `${catalog} fallback wireSize`);
      assert.equal(parsed.color, expectedColor, `${catalog} fallback color`);
    }
  });
});
