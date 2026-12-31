/**
 * Static recipes for the 45 bundled GIS skills: capability tags, library
 * identities and aliases, executables, Python/Node bindings, Docker images,
 * usage templates, version hints and installation pointers.
 *
 * Everything here is data plus pure matching helpers, so the decision engine
 * (lib/advisor.js) and the discovery layer (lib/probe.js) can share one table
 * without touching the network or the host. Recipes never execute anything:
 * they only describe what a skill needs and how a typical invocation looks.
 *
 * @module @dsh-gis/dsh-opengis-skill/recipes
 */

/** One-line descriptions of the controlled capability vocabulary. */
export const CAPABILITY_LABELS = Object.freeze({
	"vector-convert": "矢量格式转换",
	reproject: "重投影/坐标转换",
	mosaic: "影像镶嵌",
	clip: "裁剪裁切",
	"raster-calc": "栅格计算",
	cog: "云优化 GeoTIFF",
	"raster-metadata": "栅格元数据/信息",
	"vector-analysis": "矢量查询与分析",
	"spatial-join": "空间连接",
	overlay: "叠加/求交",
	buffer: "缓冲区",
	"geometry-ops": "几何运算",
	topology: "拓扑与有效性",
	"spatial-db": "空间数据库",
	"spatial-sql": "空间 SQL",
	"point-cloud": "点云处理",
	terrain: "地形水文",
	"map-render": "地图渲染出图",
	"web-map": "Web 地图",
	"3d-visualization": "三维可视化",
	tile: "瓦片与切片",
	"service-publish": "服务与图层发布",
	"rest-publish": "REST 自动化发布",
	metadata: "元数据与编目",
	photogrammetry: "无人机摄影测量",
	coordinate: "坐标参考系操作",
	"python-api": "Python 绑定/脚本",
	desktop: "QGIS 桌面/批处理",
	"windows-map": "桌面端地图控件",
	"java-lib": "Java 生态库",
	"dotnet-lib": ".NET 生态库",
	"web-map-lib": "Web 地图组件库",
	"mobile-map": "移动端/原生地图",
	pipeline: "流程编排",
	overview: "全流程索引"
});

/**
 * Phrases that signal one capability in a user request.
 *
 * Chinese phrases match as plain substrings; Latin phrases must sit on word
 * boundaries, mirroring lib/taxonomy.js so "geos" never fires inside
 * "geoserver". The table is deliberately small and request-shaped instead of
 * trying to be a dictionary.
 */
const CAPABILITY_PHRASES = Object.freeze({
	"vector-convert": ["格式转换", "转成 GeoPackage", "转成GeoPackage", "转GeoPackage", "转 GeoPackage", "转成GPKG", "转GPKG", "转为 GeoPackage", "转成 GeoJSON", "转成GeoJSON", "转为 GeoJSON", "转 GeoJSON", "转成 Shapefile", "转为 Shapefile", "shapefile 转", "shp 转", "矢量转换", "格式互转"],
	reproject: ["重投影", "投影转换", "投影变换", "转投影", "重采样", "gdalwarp", "t_srs", "转为 EPSG", "转成 EPSG"],
	mosaic: ["镶嵌", "影像拼接", "拼接影像", "gdalbuildvrt", "gdal_merge", "gdal_translate", "mosaic"],
	clip: ["裁剪", "裁切", "clip"],
	"raster-calc": ["NDVI", "栅格计算", "波段计算", "gdal_calc", "栅格代数"],
	cog: ["COG", "云优化影像", "云优化", "cloud optimized"],
	"raster-metadata": ["栅格元数据", "影像信息", "波段信息", "gdalinfo"],
	"vector-analysis": ["空间分析", "矢量分析", "属性查询", "ogrinfo", "要素读取", "空间筛选"],
	"spatial-join": ["空间连接", "空间关联", "点在多边形", "sjoin"],
	overlay: ["叠加分析", "叠加", "求交", "交集", "相交", "联合", "union", "overlay", "擦除", "掩膜"],
	buffer: ["缓冲区", "buffer"],
	"geometry-ops": ["几何运算", "几何计算", "几何处理", "几何算法", "凸包", "距离计算", "make_valid", "WKT", "WKB"],
	topology: ["拓扑异常", "拓扑校验", "拓扑关系", "拓扑", "自相交", "拓扑错误"],
	"spatial-db": ["空间数据库", "PostGIS", "空间索引", "几何字段", "shp2pgsql", "空间表", "数据库存储"],
	"spatial-sql": ["空间 SQL", "空间SQL", "SpatiaLite", "SQLite 空间", "空间查询", "DuckDB", "空间函数", "空间扩展", "Parquet"],
	"point-cloud": ["点云", "激光雷达", "LAS", "LAZ", "COPC", "地面分类", "点云滤波", "点云裁剪", "点云抽稀"],
	terrain: ["地形分析", "水文分析", "流域", "汇流", "洼地", "坡度", "坡向", "DEM 分析", "DEM分析", "地形指数", "流向", "高程"],
	"map-render": ["地图渲染", "渲染地图", "出图", "静态地图", "地图图片", "制图", "专题图", "渲染出图", "地图导出"],
	"web-map": ["网页地图", "前端地图", "交互式地图", "浏览器地图", "Web 地图", "Web地图", "地图控件", "在线地图", "地图应用", "画地图", "地图标记", "标记弹窗", "前端页面"],
	"3d-visualization": ["三维地球", "3D 地球", "三维可视化", "3D Tiles", "三维场景", "三维建筑", "glTF", "CZML", "模型贴地", "三维地图", "三维"],
	tile: ["瓦片", "切片", "离线地图包", "瓦片服务", "矢量瓦片", "底图瓦片", "切片方案", "XYZ", "MBTiles"],
	"service-publish": ["发布服务", "发布地图服务", "发布 WMS", "WMS", "WFS", "WMTS", "OGC 服务", "OGC服务", "图层发布", "发布图层", "地图服务", "服务发布", "发布 OGC", "发布地图"],
	"rest-publish": ["REST API", "自动化发布", "批量建图层", "样式配置", "发布样式", "REST 发布", "REST发布", "GeoServer REST"],
	metadata: ["元数据", "数据目录", "影像编目", "STAC", "数据编目", "资产目录"],
	photogrammetry: ["无人机", "正射影像", "三维重建", "空三", "摄影测量", "DSM", "DTM", "点云生成"],
	coordinate: ["坐标转换", "投影参数", "EPSG", "坐标参考系", "CRS", "PROJJSON", "坐标操作", "cs2cs", "坐标系转换"],
	"python-api": ["Python 绑定", "Python API", "gdal 绑定", "脚本调用", "编写脚本", "编程调用", "二次开发", "Python 脚本", "Python 接口"],
	desktop: ["QGIS 桌面", "桌面端", "QGIS 工程", "QGIS 项目", "PyQGIS", "qgis_process", "QGIS 批处理", "QGIS 脚本", "QGIS 环境", "图层自动化"],
	"windows-map": ["WPF 地图", "MAUI 地图", "WinForms 地图", ".NET 地图", "C# 地图", "桌面地图"],
	"java-lib": ["Java 几何", "GeoTools", "JTS", "Java 地图", "Java 开发", "Maven"],
	"dotnet-lib": [".NET 10", "C#", "NuGet", ".NET 库", ".NET 几何", ".NET 开发", "EF Core", ".NET"],
	"web-map-lib": ["WebGL", "六边形聚合", "时空可视化", "出行轨迹", "React 地图", "地图组件", "大数据可视化", "轨迹热力"],
	"mobile-map": ["移动端地图", "Android 地图", "iOS 地图", "原生地图", "移动端离线地图"],
	pipeline: ["管线编排", "YAML 流程", "工作流编排", "JSON 计划", "DAG", "流程编排", "自动化管线", "GIS 管线", "ETL"],
	overview: ["全流程", "技术选型", "链路串联", "端到端", "索引", "总体方案"]
});

/** Ordered capability ids; the keys of CAPABILITY_LABELS. */
export const CAPABILITY_IDS = Object.freeze(Object.keys(CAPABILITY_LABELS));

/** The controlled capability phrase table (frozen view for tests). */
export const CAPABILITIES = Object.freeze(
	Object.fromEntries(Object.entries(CAPABILITY_PHRASES).map(([id, phrases]) => [id, Object.freeze([...phrases])]))
);

/**
 * Library identities: every bundled skill belongs to one library, and a user
 * naming any alias designates that whole library. Aliases are unique across
 * libraries and matched longest-first, so "maplibre native" beats "maplibre".
 */
const LIBRARY_DEFS = {
	gdal: { label: "GDAL/OGR", aliases: ["gdal", "ogr", "ogr2ogr", "ogrinfo", "gdalwarp", "gdal_translate", "gdalinfo", "osgeo4w"], skills: ["gdal", "gdal-api"] },
	qgis: { label: "QGIS", aliases: ["qgis", "qgis_process", "pyqgis", "qgis server"], skills: ["qgis-process", "pyqgis", "qgis-server"] },
	grass: { label: "GRASS GIS", aliases: ["grass", "grass gis", "grass-gis"], skills: ["grass-gis"] },
	pdal: { label: "PDAL", aliases: ["pdal"], skills: ["pdal"] },
	whitebox: { label: "WhiteboxTools", aliases: ["whitebox", "whitebox_tools", "whitebox-tools", "wbt"], skills: ["whitebox-tools"] },
	proj: { label: "PROJ", aliases: ["proj", "cs2cs", "projinfo", "proj.db"], skills: ["proj"] },
	projnet4geoapi: { label: "ProjNet4GeoAPI", aliases: ["projnet", "projnet4geoapi"], skills: ["projnet4geoapi"] },
	geos: { label: "GEOS", aliases: ["geos"], skills: ["geos"] },
	shapely: { label: "Shapely", aliases: ["shapely", "python-shapely"], skills: ["shapely"] },
	geopandas: { label: "GeoPandas", aliases: ["geopandas", "python-geopandas"], skills: ["geopandas"] },
	"duckdb-spatial": { label: "DuckDB Spatial", aliases: ["duckdb", "duckdb-spatial", "duckdb spatial"], skills: ["duckdb-spatial"] },
	spatialite: { label: "SpatiaLite", aliases: ["spatialite", "mod_spatialite"], skills: ["spatialite"] },
	postgis: { label: "PostGIS", aliases: ["postgis", "postgresql", "postgres"], skills: ["postgis"] },
	geoserver: { label: "GeoServer", aliases: ["geoserver", "geoserver-rest-api", "geoserver rest"], skills: ["geoserver", "geoserver-rest-api"] },
	"geoserver-cloud": { label: "GeoServer Cloud", aliases: ["geoserver cloud", "geoserver-cloud"], skills: ["geoserver-cloud"] },
	geonode: { label: "GeoNode", aliases: ["geonode"], skills: ["geonode"] },
	mapserver: { label: "MapServer", aliases: ["mapserver"], skills: ["mapserver"] },
	geotools: { label: "GeoTools", aliases: ["geotools"], skills: ["geotools"] },
	jts: { label: "JTS", aliases: ["jts"], skills: ["jts"] },
	nettopologysuite: { label: "NetTopologySuite", aliases: ["nettopologysuite", "nts"], skills: ["nettopologysuite"] },
	"geometry-api-java": { label: "Esri Geometry API (Java)", aliases: ["geometry-api-java", "esri geometry api", "com.esri.geometry"], skills: ["geometry-api-java"] },
	"geometry-api-net": { label: "Esri Geometry API (.NET)", aliases: ["geometry-api-net", "opengis.esri.geometry", "esri.geometry"], skills: ["geometry-api-net"] },
	"opengis-utils-for-java": { label: "OpenGIS Utils for Java", aliases: ["opengis-utils-for-java", "ogu4j"], skills: ["opengis-utils-for-java"] },
	"opengis-utils-for-net": { label: "OpenGIS Utils for .NET", aliases: ["opengis-utils-for-net", "opengis.utils", "opengis utils .net"], skills: ["opengis-utils-for-net"] },
	"opengis-daf": { label: "OpenGisDAF", aliases: ["opengis-daf", "opengisdaf", "opengis daf"], skills: ["opengis-daf"] },
	"geopipe-agent": { label: "GeoPipeAgent", aliases: ["geopipe-agent", "geopipeagent", "geopipe agent"], skills: ["geopipe-agent"] },
	opendronemap: { label: "OpenDroneMap", aliases: ["opendronemap", "opendrone", "odm", "webodm"], skills: ["opendronemap"] },
	"stac-cog-titiler": { label: "STAC/COG/TiTiler", aliases: ["stac", "titiler", "stac-cog-titiler", "stac cog titiler", "rio-cogeo", "rio cogeo"], skills: ["stac-cog-titiler"] },
	geolibre: { label: "GeoLibre", aliases: ["geolibre"], skills: ["geolibre"] },
	mapsui: { label: "Mapsui", aliases: ["mapsui"], skills: ["mapsui"] },
	sharpmap: { label: "SharpMap", aliases: ["sharpmap"], skills: ["sharpmap"] },
	brutile: { label: "BruTile", aliases: ["brutile"], skills: ["brutile"] },
	openlayers: { label: "OpenLayers", aliases: ["openlayers"], skills: ["openlayers"] },
	leaflet: { label: "Leaflet", aliases: ["leaflet"], skills: ["leaflet"] },
	"maplibre-gl-js": { label: "MapLibre GL JS", aliases: ["maplibre", "maplibre-gl", "maplibre-gl-js", "maplibre gl js", "node-maplibre"], skills: ["maplibre-gl-js"] },
	"maplibre-native": { label: "MapLibre Native", aliases: ["maplibre-native", "maplibre native", "maplibre native sdk"], skills: ["maplibre-native"] },
	"mapbox-gl-js": { label: "Mapbox GL JS", aliases: ["mapbox", "mapbox-gl", "mapbox-gl-js", "mapbox gl js"], skills: ["mapbox-gl-js"] },
	cesiumjs: { label: "CesiumJS", aliases: ["cesium", "cesiumjs", "cesium ion"], skills: ["cesiumjs"] },
	"deck-gl": { label: "deck.gl", aliases: ["deck.gl", "deck-gl", "deckgl"], skills: ["deck-gl"] },
	"kepler-gl": { label: "Kepler.gl", aliases: ["kepler.gl", "kepler-gl", "kepler"], skills: ["kepler-gl"] },
	"opengis-all": { label: "OpenGIS 全流程索引", aliases: ["opengis-all"], skills: ["opengis-all"] }
};

/** Frozen library table keyed by canonical library id. */
export const LIBRARIES = Object.freeze(
	Object.fromEntries(
		Object.entries(LIBRARY_DEFS).map(([id, def]) => [
			id,
			Object.freeze({ id, label: def.label, aliases: Object.freeze([...def.aliases]), skills: Object.freeze([...def.skills]) })
		])
	)
);

/** One recipe per bundled skill. */
const RECIPE_DEFS = {
	gdal: { library: "gdal", kind: "cli", binaries: ["gdalinfo", "ogrinfo", "ogr2ogr", "gdalwarp", "gdal_translate", "gdalbuildvrt", "gdal_calc.py"], pythonModules: [], capabilities: ["vector-convert", "reproject", "mosaic", "clip", "raster-calc", "cog", "raster-metadata"], usage: { "vector-convert": "ogr2ogr -f GPKG out.gpkg in.shp", reproject: "gdalwarp -t_srs EPSG:4326 in.tif out.tif", mosaic: "gdalbuildvrt mosaic.vrt tiles/*.tif && gdal_translate -of COG mosaic.vrt mosaic.tif", clip: "gdalwarp -cutline boundary.geojson -crop_to_cutline in.tif out.tif", "raster-calc": "gdal_calc.py -A band_a.tif --A_band=1 --calc=\"(A>0)*A\" --outfile=out.tif", cog: "gdal_translate -of COG in.tif out_cog.tif", "raster-metadata": "gdalinfo -json in.tif" }, defaultUsage: "gdalinfo --version && ogr2ogr -f GPKG out.gpkg in.shp", pythonUsage: "python -c \"from osgeo import gdal; gdal.Warp('out.tif', 'in.tif', dstSRS='EPSG:4326')\"", taskKeywords: ["格式转换", "重投影", "镶嵌", "栅格裁剪", "重采样", "COG"], minVersion: "3.0", versionHint: "GDAL 3.11+ 提供统一 gdal 命令；低版本用 ogr2ogr/gdalwarp 等分命令", installHint: "OSGeo4W（Windows）或 conda-forge 的 gdal" },
	"gdal-api": { library: "gdal", kind: "python", binaries: [], pythonModules: ["osgeo"], capabilities: ["python-api"], usage: {}, defaultUsage: "python -c \"from osgeo import gdal; ds=gdal.Open('in.tif'); print(ds.RasterXSize, ds.GetProjection())\"", taskKeywords: ["GDAL 绑定", "Python 绑定", "驱动注册", "异常处理"], installHint: "conda-forge gdal 或 OSGeo4W（自带 osgeo Python 绑定）" },
	"qgis-process": { library: "qgis", kind: "cli", binaries: ["qgis_process"], pythonModules: [], capabilities: ["desktop", "buffer", "clip", "reproject", "overlay"], usage: { buffer: "qgis_process run native:buffer -- --INPUT=in.gpkg --DISTANCE=100 --OUTPUT=out.gpkg", clip: "qgis_process run native:clip -- --INPUT=in.gpkg --OVERLAY=boundary.gpkg --OUTPUT=out.gpkg", reproject: "qgis_process run native:reprojectlayer -- --INPUT=in.gpkg --TARGET_CRS=EPSG:3857 --OUTPUT=out.gpkg", overlay: "qgis_process run native:intersection -- --INPUT=a.gpkg --OVERLAY=b.gpkg --OUTPUT=out.gpkg" }, defaultUsage: "qgis_process list --json", taskKeywords: ["qgis_process", "命令行算法", "无界面运行"], minVersion: "3.0", versionHint: "QGIS 3.x 与 4.x 的 qgis_process 参数略有差异，先运行 qgis_process list --json 核对", installHint: "安装 QGIS（OSGeo4W 或官方安装包）" },
	pyqgis: { library: "qgis", kind: "python", binaries: [], pythonModules: ["qgis"], capabilities: ["python-api", "desktop"], usage: {}, defaultUsage: "python -c \"from qgis.core import QgsApplication, QgsVectorLayer; app=QgsApplication([], False); app.initQgis(); print(QgsVectorLayer('in.gpkg', 'layer', 'ogr').isValid())\"", taskKeywords: ["PyQGIS", "QGIS 脚本", "QGIS 环境", "initQgis", "图层自动化"], installHint: "安装 QGIS，使用其自带 Python（python-qgis）" },
	"qgis-server": { library: "qgis", kind: "service", binaries: ["qgis_mapserv.fcgi"], pythonModules: [], capabilities: ["service-publish"], usage: {}, defaultUsage: "qgis_mapserv.fcgi MAP=project.qgs SERVICE=WMS REQUEST=GetCapabilities", taskKeywords: ["QGIS Server", "fcgi", "服务参数调优"], installHint: "安装 QGIS Server（qgis_mapserv.fcgi）并配置 Nginx/Apache FastCGI" },
	"grass-gis": { library: "grass", kind: "cli", binaries: ["grass"], pythonModules: [], capabilities: ["terrain", "raster-calc", "vector-analysis"], usage: { terrain: "grass --tmp-project EPSG:4326 --exec r.watershed elevation=dem.tif threshold=1000 accumulation=flowacc.tif", "raster-calc": "grass --tmp-project EPSG:4326 --exec r.mapcalc expression='ndvi=float(b4-b3)/(b4+b3)'" }, defaultUsage: "grass --version", taskKeywords: ["GRASS", "区域设置", "流域分析", "栅格代数"], minVersion: "7.0", versionHint: "GRASS 8.x 支持 --tmp-project / --exec；旧版用 grass -c 临时项目", installHint: "OSGeo4W、系统包管理器或 conda-forge 安装 grass" },
	pdal: { library: "pdal", kind: "cli", binaries: ["pdal"], pythonModules: [], capabilities: ["point-cloud"], usage: { "point-cloud": "pdal translate in.las out.laz assigns=Classification" }, defaultUsage: "pdal info --summary in.las", taskKeywords: ["点云滤波", "LAS", "地面分类", "PDAL"], minVersion: "2.0", versionHint: "PDAL 2.x 的 pipeline JSON 与 pdal translate 参数稳定；先 pdal --version 核对", installHint: "conda-forge pdal 或 OSGeo4W（本机常见于 OSGeo4W 的 bin 目录）" },
	"whitebox-tools": { library: "whitebox", kind: "cli", binaries: ["whitebox_tools"], pythonModules: [], capabilities: ["terrain", "raster-calc"], usage: { terrain: "whitebox_tools --run=FillDepressions --wd=out --dem=dem.tif --output=filled.tif" }, defaultUsage: "whitebox_tools --version", taskKeywords: ["WhiteboxTools", "洼地填充", "汇流累积", "地形指数"], minVersion: "2.0", versionHint: "WhiteboxTools 2.x 用 --run=<工具名> --wd=<工作目录>", installHint: "conda-forge whitebox_tools 或下载官方发行包" },
	proj: { library: "proj", kind: "cli", binaries: ["projinfo", "cs2cs", "proj"], pythonModules: ["pyproj"], capabilities: ["coordinate"], usage: { coordinate: "cs2cs EPSG:4326 EPSG:3857" }, defaultUsage: "projinfo EPSG:4326", pythonUsage: "python -c \"from pyproj import Transformer; print(Transformer.from_crs('EPSG:4326', 'EPSG:3857', always_xy=True).transform(116.4, 39.9))\"", taskKeywords: ["PROJ", "坐标转换", "投影参数", "EPSG"], minVersion: "7.0", versionHint: "PROJ 9.x 推荐 projinfo/cs2cs；低版本不支持部分网格与 WKT2 选项", installHint: "OSGeo4W / conda-forge proj（或 pip install pyproj）" },
	projnet4geoapi: { library: "projnet4geoapi", kind: "library", binaries: ["dotnet"], pythonModules: [], capabilities: ["coordinate", "dotnet-lib"], usage: {}, defaultUsage: "dotnet add package ProjNet && dotnet run # CoordinateSystemFactory.CreateFromWkt / CoordinateTransformationFactory.CreateFromCoordinateSystems", taskKeywords: ["ProjNet", "坐标转换", "EPSG 解析"], installHint: "安装 .NET SDK，通过 NuGet 引入 ProjNet" },
	geos: { library: "geos", kind: "cli", binaries: ["geos-config"], pythonModules: [], capabilities: ["geometry-ops", "topology"], usage: {}, defaultUsage: "geos-config --version # 然后在 C/C++ 中链接 geos::geom 或使用 C API", taskKeywords: ["GEOS", "拓扑异常", "叠加失败", "C 接口"], installHint: "conda-forge geos 或从源码构建；OSGeo4W 通常自带" },
	shapely: { library: "shapely", kind: "python", binaries: [], pythonModules: ["shapely"], capabilities: ["geometry-ops", "topology", "buffer", "overlay"], usage: { "geometry-ops": "python -c \"from shapely import union_all; from shapely.geometry import Point; print(union_all([Point(0,0).buffer(1), Point(1,0).buffer(1)]).wkt)\"", buffer: "python -c \"from shapely.geometry import Point; print(Point(0, 0).buffer(1).wkt)\"", topology: "python -c \"from shapely import make_valid; from shapely.geometry import Polygon; print(make_valid(Polygon([(0,0),(1,1),(1,0),(0,1),(0,0)])).wkt)\"", overlay: "python -c \"from shapely.geometry import box; print(box(0,0,2,2).intersection(box(1,1,3,3)).wkt)\"" }, defaultUsage: "python -c \"import shapely; print(shapely.geos_version)\"", taskKeywords: ["Shapely", "缓冲区", "相交判断", "有效性修复"], installHint: "pip install shapely 或 conda install shapely" },
	geopandas: { library: "geopandas", kind: "python", binaries: [], pythonModules: ["geopandas"], capabilities: ["vector-analysis", "spatial-join", "overlay", "vector-convert", "buffer", "map-render", "clip"], usage: { "vector-convert": "python -c \"import geopandas as gpd; gpd.read_file('in.shp').to_file('out.gpkg', driver='GPKG')\"", "spatial-join": "python -c \"import geopandas as gpd; a=gpd.read_file('a.gpkg'); b=gpd.read_file('b.gpkg'); print(gpd.sjoin(a, b, how='inner', predicate='intersects').head())\"", overlay: "python -c \"import geopandas as gpd; a=gpd.read_file('a.gpkg'); b=gpd.read_file('b.gpkg'); a.overlay(b, how='intersection').to_file('out.gpkg', driver='GPKG')\"", buffer: "python -c \"import geopandas as gpd; g=gpd.read_file('in.gpkg'); g.geometry=g.buffer(100); g.to_file('out.gpkg', driver='GPKG')\"", "map-render": "python -c \"import geopandas as gpd; gpd.read_file('in.gpkg').plot(column='name', legend=True).figure.savefig('out.png', dpi=150)\"", clip: "python -c \"import geopandas as gpd; a=gpd.read_file('in.gpkg'); b=gpd.read_file('boundary.gpkg'); gpd.clip(a, b).to_file('out.gpkg', driver='GPKG')\"" }, defaultUsage: "python -c \"import geopandas as gpd; print(gpd.__version__); print(gpd.read_file('in.gpkg').crs)\"", taskKeywords: ["GeoDataFrame", "空间连接", "叠加分析", "出图"], installHint: "pip install geopandas 或 conda install geopandas（建议 conda-forge）" },
	"duckdb-spatial": { library: "duckdb-spatial", kind: "cli", binaries: ["duckdb"], pythonModules: ["duckdb"], capabilities: ["spatial-sql", "spatial-db", "spatial-join"], usage: { "spatial-sql": "duckdb -c \"INSTALL spatial; LOAD spatial; SELECT ST_AsText(ST_Point(116.4, 39.9));\"" }, defaultUsage: "duckdb -c \"INSTALL spatial; LOAD spatial; SELECT ST_AsText(ST_Point(116.4, 39.9));\"", pythonUsage: "python -c \"import duckdb; con=duckdb.connect(); con.execute('INSTALL spatial; LOAD spatial'); print(con.execute('SELECT ST_AsText(ST_Point(116.4, 39.9))').fetchall())\"", taskKeywords: ["DuckDB", "Parquet", "列式分析", "空间函数"], installHint: "pip install duckdb 或下载 DuckDB CLI（spatial 扩展首次使用需联网下载）" },
	spatialite: { library: "spatialite", kind: "cli", binaries: ["spatialite", "spatialite_tool"], pythonModules: [], capabilities: ["spatial-sql", "spatial-db"], usage: { "spatial-sql": "spatialite out.sqlite \"SELECT InitSpatialMetaData(1);\"" }, defaultUsage: "spatialite out.sqlite \"SELECT InitSpatialMetaData(1);\"", taskKeywords: ["SpatiaLite", "SQLite", "空间 SQL"], installHint: "安装 SpatiaLite（OSGeo4W / conda-forge libspatialite）" },
	postgis: { library: "postgis", kind: "service", binaries: ["psql"], pythonModules: [], images: ["postgis/postgis"], capabilities: ["spatial-db", "spatial-sql", "spatial-join"], usage: { "spatial-db": "psql -h localhost -U postgres -d gis -c \"CREATE EXTENSION IF NOT EXISTS postgis;\"", "spatial-join": "psql -h localhost -U postgres -d gis -c \"SELECT a.id, b.id FROM a JOIN b ON ST_Intersects(a.geom, b.geom);\"" }, defaultUsage: "psql --version", taskKeywords: ["PostGIS", "空间数据库", "空间索引", "几何字段"], installHint: "Docker 运行 postgis/postgis，或安装 PostgreSQL + PostGIS 扩展" },
	geoserver: { library: "geoserver", kind: "service", binaries: [], pythonModules: [], images: ["docker.osgeo.org/geoserver", "geoserver"], capabilities: ["service-publish"], usage: { "service-publish": "docker run -d -p 8080:8080 --name geoserver docker.osgeo.org/geoserver:3.0.2" }, defaultUsage: "curl -s http://localhost:8080/geoserver/rest/about/version.json", taskKeywords: ["GeoServer", "WMS", "WFS", "图层发布", "样式配置"], installHint: "Docker 运行 docker.osgeo.org/geoserver，或部署 geoserver-3.0.2-bin.zip（需 Java 17/21）" },
	"geoserver-rest-api": { library: "geoserver", kind: "service", binaries: [], pythonModules: [], images: ["docker.osgeo.org/geoserver", "geoserver"], capabilities: ["rest-publish", "service-publish"], usage: { "rest-publish": "curl -u admin:geoserver -X POST http://localhost:8080/geoserver/rest/workspaces -H \"Content-Type: application/json\" -d '{\"workspace\":{\"name\":\"demo\"}}'" }, defaultUsage: "curl -u admin:geoserver http://localhost:8080/geoserver/rest/about/version.json", taskKeywords: ["REST 发布", "批量建图层", "自动化发布"], installHint: "同 geoserver：先有可访问的 GeoServer 实例，再用 REST API 自动化" },
	"geoserver-cloud": { library: "geoserver-cloud", kind: "service", binaries: [], pythonModules: [], images: ["geoservercloud/geoserver-cloud"], capabilities: ["service-publish", "pipeline"], usage: {}, defaultUsage: "docker compose up -d # 使用 geoservercloud/geoserver-cloud 发行包与 compose 编排", taskKeywords: ["微服务", "集群部署", "Kubernetes"], installHint: "准备 Kubernetes 或 Docker Compose 集群，加载 geoservercloud/geoserver-cloud 镜像" },
	geonode: { library: "geonode", kind: "service", binaries: [], pythonModules: [], images: ["geonode/geonode"], capabilities: ["service-publish", "metadata"], usage: {}, defaultUsage: "docker compose up -d # GeoNode 5.1.1 compose（geonode/geonode）", taskKeywords: ["GeoNode", "元数据", "数据目录"], installHint: "Docker 运行 geonode/geonode 5.1.1 compose" },
	mapserver: { library: "mapserver", kind: "cli", binaries: ["mapserv", "map2img"], pythonModules: [], capabilities: ["service-publish", "map-render"], usage: { "service-publish": "mapserv -v", "map-render": "map2img -m mapfile.map -o out.png -s 1024 768" }, defaultUsage: "mapserv -v", taskKeywords: ["MapServer", "mapfile", "地图服务发布"], installHint: "OSGeo4W 或 conda-forge mapserver" },
	geotools: { library: "geotools", kind: "library", binaries: ["java"], pythonModules: [], capabilities: ["java-lib", "geometry-ops", "map-render", "vector-analysis"], usage: {}, defaultUsage: "mvn -q compile exec:java # pom 引入 org.geotools:gt-main / gt-shapefile / gt-geopkg（JDK 17）", taskKeywords: ["GeoTools", "要素读取", "渲染出图"], installHint: "安装 JDK 17 与 Maven，通过 OSGeo 仓库引入 GeoTools" },
	jts: { library: "jts", kind: "library", binaries: ["java"], pythonModules: [], capabilities: ["java-lib", "geometry-ops", "topology"], usage: {}, defaultUsage: "mvn -q test # pom 引入 org.locationtech.jts:jts-core:1.20.0", taskKeywords: ["JTS", "空间关系判断", "精度问题"], installHint: "JDK 17 + Maven；引入 org.locationtech.jts:jts-core:1.20.0" },
	nettopologysuite: { library: "nettopologysuite", kind: "library", binaries: ["dotnet"], pythonModules: [], capabilities: ["dotnet-lib", "geometry-ops", "topology"], usage: {}, defaultUsage: "dotnet add package NetTopologySuite && dotnet run # GeometryFactory + NetTopologySuite.Geometries", taskKeywords: ["NetTopologySuite", "NTS", "EF Core 空间"], installHint: "安装 .NET SDK，通过 NuGet 引入 NetTopologySuite" },
	"geometry-api-java": { library: "geometry-api-java", kind: "library", binaries: ["java"], pythonModules: [], capabilities: ["java-lib", "geometry-ops"], usage: {}, defaultUsage: "mvn -q compile # pom 引入 com.esri.geometry:esri-geometry-api:2.2.4", taskKeywords: ["Esri 几何", "GeometryEngine", "Java 几何"], installHint: "JDK + Maven；Maven Central 引入 com.esri.geometry:esri-geometry-api:2.2.4" },
	"geometry-api-net": { library: "geometry-api-net", kind: "library", binaries: ["dotnet"], pythonModules: [], capabilities: ["dotnet-lib", "geometry-ops"], usage: {}, defaultUsage: "dotnet add package OpenGIS.Esri.Geometry.Core && dotnet run", taskKeywords: ["Esri 几何", "反序列化几何", "WKB", "GeoJSON 转几何"], installHint: ".NET SDK + NuGet OpenGIS.Esri.Geometry.Core 1.0.9" },
	"opengis-utils-for-java": { library: "opengis-utils-for-java", kind: "library", binaries: ["java"], pythonModules: [], capabilities: ["java-lib", "geometry-ops", "coordinate", "topology"], usage: {}, defaultUsage: "mvn -q compile # 引入 com.znlgis.ogu4j:ogu4j:1.0.0，调用 OguLayerUtil / GeometryUtil / CrsUtil", taskKeywords: ["OGU4J", "CGCS2000", "拓扑校验"], installHint: "JDK + Maven；引入 com.znlgis.ogu4j:ogu4j:1.0.0" },
	"opengis-utils-for-net": { library: "opengis-utils-for-net", kind: "library", binaries: ["dotnet"], pythonModules: [], capabilities: ["dotnet-lib", "geometry-ops", "coordinate", "vector-convert"], usage: {}, defaultUsage: "dotnet add package OpenGIS.Utils --version 1.1.2 && dotnet run # OguLayerUtil.ReadLayer / WriteLayer", taskKeywords: ["OguLayerUtil", "格式互转", "GBK 乱码"], installHint: ".NET SDK + NuGet OpenGIS.Utils 1.1.2（需匹配的 GDAL 原生库）" },
	"opengis-daf": { library: "opengis-daf", kind: "cli", binaries: ["daf"], pythonModules: [], capabilities: ["pipeline"], usage: {}, defaultUsage: "daf validate plan.json && daf run plan.json", taskKeywords: ["OpenGisDAF", "JSON 计划", "DAG 执行"], installHint: "安装 OpenGisDAF（.NET 10 源码构建后提供 daf 命令）" },
	"geopipe-agent": { library: "geopipe-agent", kind: "python", binaries: ["geopipe-agent"], pythonModules: ["geopipe_agent"], capabilities: ["pipeline"], usage: {}, defaultUsage: "geopipe-agent validate pipeline.yaml && geopipe-agent run pipeline.yaml", taskKeywords: ["GeoPipeAgent", "YAML 流程", "管线编排"], installHint: "源码安装 geopipe-agent（0.1.0，尚未发布到 PyPI）" },
	opendronemap: { library: "opendronemap", kind: "service", binaries: ["odm"], pythonModules: [], images: ["opendronemap/odm"], capabilities: ["photogrammetry", "3d-visualization"], usage: {}, defaultUsage: "docker run --rm -v \"$PWD/data:/code/data\" opendronemap/odm --project-path /code --dsm --dtm --orthophoto-resolution 2", taskKeywords: ["无人机", "正射影像", "三维重建", "空三"], installHint: "Docker 运行 opendronemap/odm，或使用 WebODM 4.0.0 compose" },
	"stac-cog-titiler": { library: "stac-cog-titiler", kind: "python", binaries: ["rio"], pythonModules: ["titiler", "pystac_client", "rio_cogeo"], capabilities: ["metadata", "tile", "cog"], usage: { metadata: "python -c \"from pystac_client import Client; cat=Client.open('https://example.com/stac'); print([i.id for i in cat.search(collections=['sentinel-2']).items()][:5])\"", tile: "uvicorn titiler.application.main:app --host 127.0.0.1 --port 8000 # GET /cog/tiles/{z}/{x}/{y}.png?url=...", cog: "rio cogeo create in.tif out_cog.tif" }, defaultUsage: "rio --version", taskKeywords: ["STAC", "TiTiler", "动态切片", "影像编目", "云优化影像"], installHint: "pip install rio-cogeo titiler pystac-client" },
	geolibre: { library: "geolibre", kind: "python", binaries: [], pythonModules: ["geolibre"], images: ["ghcr.io/opengeos/geolibre"], capabilities: ["desktop", "web-map"], usage: {}, defaultUsage: "python -c \"import geolibre as lib; m=lib.Map(); m.add_geojson('in.geojson'); m\"", taskKeywords: ["GeoLibre", "桌面应用", "本地项目"], installHint: "pip install geolibre 或 docker run ghcr.io/opengeos/geolibre" },
	"kepler-gl": { library: "kepler-gl", kind: "node", binaries: [], pythonModules: [], nodeModules: ["kepler.gl", "@kepler.gl/components", "@kepler.gl/actions"], capabilities: ["web-map", "web-map-lib", "3d-visualization"], usage: {}, defaultUsage: "npm run dev # import { KeplerGl } from '@kepler.gl/components'; 用 addDataToMap({info, data}) 挂载数据", taskKeywords: ["Kepler.gl", "时空可视化", "出行轨迹"], installHint: "npm install kepler.gl @kepler.gl/components @kepler.gl/actions（React/Redux 项目）" },
	openlayers: { library: "openlayers", kind: "node", binaries: [], pythonModules: [], nodeModules: ["ol"], capabilities: ["web-map", "web-map-lib"], usage: {}, defaultUsage: "npm run dev # import Map, View from 'ol'; import TileLayer from 'ol/layer/Tile'; 用 fromLonLat([lng, lat]) 配坐标", taskKeywords: ["OpenLayers", "前端地图", "绘制编辑"], installHint: "npm install ol（项目 package.json 已声明）" },
	leaflet: { library: "leaflet", kind: "node", binaries: [], pythonModules: [], nodeModules: ["leaflet"], capabilities: ["web-map", "web-map-lib"], usage: {}, defaultUsage: "npm run dev # L.map('map').setView([lat, lng], 12); L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(map)", taskKeywords: ["Leaflet", "网页地图", "标记弹窗"], installHint: "npm install leaflet" },
	"maplibre-gl-js": { library: "maplibre-gl-js", kind: "node", binaries: [], pythonModules: [], nodeModules: ["maplibre-gl"], capabilities: ["web-map", "web-map-lib", "3d-visualization"], usage: {}, defaultUsage: "npm run dev # new maplibregl.Map({container, style:{version:8,sources:{},layers:[]}, center:[lng, lat], zoom:10})", taskKeywords: ["MapLibre", "免密钥", "地形夸张"], installHint: "npm install maplibre-gl" },
	"mapbox-gl-js": { library: "mapbox-gl-js", kind: "node", binaries: [], pythonModules: [], nodeModules: ["mapbox-gl"], capabilities: ["web-map", "web-map-lib", "3d-visualization"], usage: {}, defaultUsage: "npm run dev # mapboxgl.accessToken 从环境变量读取；new mapboxgl.Map({container, style: 'mapbox://styles/mapbox/streets-v12'})", taskKeywords: ["Mapbox", "样式表达式", "矢量瓦片渲染", "三维建筑"], installHint: "npm install mapbox-gl（需 Mapbox token，放环境变量）" },
	cesiumjs: { library: "cesiumjs", kind: "node", binaries: [], pythonModules: [], nodeModules: ["cesium"], capabilities: ["3d-visualization", "web-map", "web-map-lib"], usage: {}, defaultUsage: "npm run dev # new Cesium.Viewer('cesiumContainer'); Cesium.Ion.defaultAccessToken 由环境变量注入；CESIUM_BASE_URL 指向静态资源", taskKeywords: ["三维地球", "3D Tiles", "倾斜摄影", "CZML", "模型贴地"], installHint: "npm install cesium" },
	"deck-gl": { library: "deck-gl", kind: "node", binaries: [], pythonModules: [], nodeModules: ["deck.gl", "@deck.gl/core"], capabilities: ["web-map", "web-map-lib", "3d-visualization"], usage: {}, defaultUsage: "npm run dev # new Deck({parent, layers:[new ScatterplotLayer({data, getPosition})]})", taskKeywords: ["大数据可视化", "六边形聚合", "WebGL 图层", "轨迹热力"], installHint: "npm install deck.gl @deck.gl/core" },
	"maplibre-native": { library: "maplibre-native", kind: "node", binaries: [], pythonModules: [], nodeModules: ["@maplibre/maplibre-gl-native"], capabilities: ["mobile-map", "web-map-lib"], usage: {}, defaultUsage: "npm run dev # const mbgl = require('@maplibre/maplibre-gl-native'); const map = new mbgl.Map({request}); map.load(style); map.render({width, height}, callback)", taskKeywords: ["移动端地图", "离线地图包", "Android 地图"], installHint: "Android/iOS/Node 引入 @maplibre/maplibre-gl-native" },
	mapsui: { library: "mapsui", kind: "library", binaries: ["dotnet"], pythonModules: [], capabilities: ["dotnet-lib", "windows-map", "map-render"], usage: {}, defaultUsage: "dotnet add package Mapsui --version 5.1.0 && dotnet run # MapControl 中 AddLayer", taskKeywords: ["Mapsui", "WPF 地图", "MAUI 地图"], installHint: ".NET SDK + NuGet Mapsui 5.1.0（Mapsui.Wpf / Mapsui.Maui）" },
	sharpmap: { library: "sharpmap", kind: "library", binaries: ["dotnet"], pythonModules: [], capabilities: ["dotnet-lib", "windows-map", "map-render"], usage: {}, defaultUsage: "dotnet add package SharpMap --version 1.2.0 && dotnet run # new Map(size); new VectorLayer(...); map.GetMap()", taskKeywords: ["SharpMap", "WinForms 地图", "专题渲染"], installHint: ".NET Framework 4.7.2 + NuGet SharpMap 1.2.0" },
	brutile: { library: "brutile", kind: "library", binaries: ["dotnet"], pythonModules: [], capabilities: ["dotnet-lib", "tile"], usage: {}, defaultUsage: "dotnet add package BruTile --version 6.0.0 && dotnet run # HttpTileSource + KnownTileSources.Create", taskKeywords: ["瓦片", "底图", "切片方案", "MBTiles", "离线地图"], installHint: ".NET SDK + NuGet BruTile 6.0.0" },
	"opengis-all": { library: "opengis-all", kind: "meta", binaries: [], pythonModules: [], capabilities: ["overview"], usage: {}, defaultUsage: "先按 opengis-all 索引定位阶段，再加载具体技能（如 gdal → geoserver → openlayers）", taskKeywords: ["全流程", "技术选型", "链路串联"], installHint: "随包技能，无需本机工具" }
};

/** Frozen recipe table keyed by skill name. */
export const RECIPES = Object.freeze(
	Object.fromEntries(
		Object.entries(RECIPE_DEFS).map(([skill, def]) => [
			skill,
			Object.freeze({
				skill,
				library: def.library,
				kind: def.kind,
				binaries: Object.freeze([...(def.binaries ?? [])]),
				pythonModules: Object.freeze([...(def.pythonModules ?? [])]),
				nodeModules: Object.freeze([...(def.nodeModules ?? [])]),
				images: Object.freeze([...(def.images ?? [])]),
				capabilities: Object.freeze([...(def.capabilities ?? [])]),
				usage: Object.freeze({ ...(def.usage ?? {}) }),
				defaultUsage: def.defaultUsage,
				...(def.pythonUsage === undefined ? {} : { pythonUsage: def.pythonUsage }),
				taskKeywords: Object.freeze([...(def.taskKeywords ?? [])]),
				...(def.minVersion === undefined ? {} : { minVersion: def.minVersion }),
				versionHint: def.versionHint ?? null,
				installHint: def.installHint ?? ""
			})
		])
	)
);

/** Every executable named by any recipe, with the libraries it belongs to. */
const BINARY_OWNERS = (() => {
	const owners = new Map();
	for (const recipe of Object.values(RECIPES)) {
		for (const binary of recipe.binaries) {
			const list = owners.get(binary) ?? [];
			if (!list.includes(recipe.library)) list.push(recipe.library);
			owners.set(binary, list);
		}
	}
	return owners;
})();

/** Compare two strings by code point. */
function compareCodePoints(left, right) {
	return left === right ? 0 : left < right ? -1 : 1;
}

/**
 * The recipe of one skill.
 *
 * @param skill - kebab-case skill name.
 * @returns the frozen recipe, or undefined for an unknown skill.
 */
export function recipeOf(skill) {
	return Object.hasOwn(RECIPES, skill) ? RECIPES[skill] : undefined;
}

/**
 * Every recipe, in skill-name order.
 *
 * @returns the frozen recipe list.
 */
export function allRecipes() {
	return Object.keys(RECIPES).sort(compareCodePoints).map((skill) => RECIPES[skill]);
}

/**
 * Every library id, in definition order.
 *
 * @returns the library ids.
 */
export function libraryIds() {
	return Object.keys(LIBRARIES);
}

/**
 * The recipes that belong to one library.
 *
 * @param library - canonical library id.
 * @returns the frozen recipes, or an empty list for an unknown library.
 */
export function recipesOfLibrary(library) {
	const def = LIBRARIES[library];
	return def === undefined ? [] : def.skills.map((skill) => RECIPES[skill]);
}

/**
 * The libraries that own one executable.
 *
 * @param binary - executable base name (without path or extension).
 * @returns the library ids, empty when the binary is not a GIS recipe binary.
 */
export function librariesOfBinary(binary) {
	return BINARY_OWNERS.has(binary) ? [...BINARY_OWNERS.get(binary)] : [];
}

/**
 * Every executable named by the recipes, in definition order.
 *
 * @returns the binary base names.
 */
export function recipeBinaries() {
	return [...BINARY_OWNERS.keys()];
}

/**
 * Normalize a user-supplied library name to a canonical library id.
 *
 * @param name - a library id, alias or skill name.
 * @returns the canonical library id, or undefined when nothing matches.
 */
export function resolveLibraryName(name) {
	if (typeof name !== "string") return undefined;
	const needle = name.trim().toLowerCase();
	if (Object.hasOwn(LIBRARIES, needle)) return needle;
	for (const [id, def] of Object.entries(LIBRARIES)) {
		if (def.aliases.includes(needle) || def.skills.includes(needle)) return id;
	}
	return undefined;
}

/** Report whether a character continues a Latin term. */
function isTermCharacter(character) {
	return character.length > 0 && /[a-z0-9]/u.test(character);
}

/**
 * Find the first boundary-valid occurrence of a lowercased term.
 *
 * @param text - lowercased text.
 * @param needle - lowercased term.
 * @returns the index, or -1.
 */
function findTermIndex(text, needle) {
	if (!/[a-z]/u.test(needle)) return text.indexOf(needle);
	let index = text.indexOf(needle);
	while (index !== -1) {
		const before = index === 0 ? "" : text[index - 1];
		const after = text[index + needle.length] ?? "";
		if (!isTermCharacter(before) && !isTermCharacter(after)) return index;
		index = text.indexOf(needle, index + 1);
	}
	return -1;
}

/**
 * Report whether one lowercased text contains a term.
 *
 * Latin terms must sit on non-alphanumeric boundaries so "geos" does not fire
 * inside "geoserver"; terms without ASCII letters (Chinese) match as plain
 * substrings.
 *
 * @param text - the lowercased text.
 * @param term - the phrase to look for.
 * @returns whether the term occurs.
 */
export function containsTerm(text, term) {
	return findTermIndex(String(text ?? "").toLowerCase(), String(term).toLowerCase()) !== -1;
}

/**
 * Extract the capability tags a request mentions.
 *
 * @param task - the user task text.
 * @returns the matched capability ids, ordered by first phrase occurrence.
 */
export function extractCapabilities(task) {
	const text = String(task ?? "").toLowerCase();
	const hits = [];
	for (const [id, phrases] of Object.entries(CAPABILITIES)) {
		let first = -1;
		for (const phrase of phrases) {
			const index = findTermIndex(text, phrase.toLowerCase());
			if (index !== -1 && (first === -1 || index < first)) first = index;
		}
		if (first !== -1) hits.push({ id, index: first });
	}
	return hits.sort((left, right) => left.index - right.index || compareCodePoints(left.id, right.id)).map((hit) => hit.id);
}

/**
 * Find every library mentioned in a request.
 *
 * Longest alias wins inside an overlapping span, so "maplibre native" resolves
 * to maplibre-native rather than maplibre and "geoserver cloud" to
 * geoserver-cloud rather than geoserver. Only non-alphanumeric boundaries count
 * for ASCII aliases.
 *
 * @param task - the request text.
 * @returns matches sorted by start index: { library, alias, start, end, imperative, negated }.
 */
export function matchLibraries(task) {
	const text = String(task ?? "").toLowerCase();
	const candidates = [];
	for (const [library, def] of Object.entries(LIBRARIES)) {
		for (const alias of def.aliases) {
			const needle = alias.toLowerCase();
			let index = text.indexOf(needle);
			while (index !== -1) {
				const before = index === 0 ? "" : text[index - 1];
				const after = text[index + needle.length] ?? "";
				if (!isTermCharacter(before) && !isTermCharacter(after)) {
					candidates.push({ library, alias, start: index, end: index + needle.length });
				}
				index = text.indexOf(needle, index + 1);
			}
		}
	}
	// Longest span first, then earlier position, then library id for determinism.
	candidates.sort((left, right) => right.end - right.start - (left.end - left.start) || left.start - right.start || compareCodePoints(left.library, right.library));
	const chosen = [];
	for (const candidate of candidates) {
		if (chosen.some((taken) => candidate.start < taken.end && candidate.end > taken.start)) continue;
		chosen.push(candidate);
	}
	chosen.sort((left, right) => left.start - right.start || compareCodePoints(left.library, right.library));
	return chosen.map((match) => ({ ...match, imperative: isImperativeContext(text, match.start), negated: isNegatedContext(text, match.start) }));
}

/**
 * Report whether the text right before an alias is negated ("不用/别用/不要用 …").
 *
 * A negated mention must never read as an explicit designation, and the
 * "能不能/可不可以" A-not-A question must not be mistaken for a negation.
 *
 * @param text - lowercased request text.
 * @param start - index where the alias starts.
 * @returns whether the alias is negated.
 */
function isNegatedContext(text, start) {
	const before = text.slice(Math.max(0, start - 16), start);
	return /(?:(?<![能可])(?:不能|不可|不宜|不适合|无法|没法)|不|不要|别|勿|莫|无需|无须|不需要|不必|避免|不是|而非|并非|不考虑|排除)\s*(?:再|继续)?\s*(?:用|使用|采用|通过|借助|基于|指定|走|调用)?\s*(?:[A-Za-z0-9_.\-/\\:]+\s*(?:的\s*)?)?[\x60"'“‘]?\s*$/u.test(before);
}

/**
 * Report whether the text right before an alias reads as an explicit
 * designation ("用/使用/采用/通过/基于 …") rather than a passing mention.
 *
 * @param text - lowercased request text.
 * @param start - index where the alias starts.
 * @returns whether the alias is designated imperatively.
 */
function isImperativeContext(text, start) {
	const before = text.slice(Math.max(0, start - 14), start);
	if (isNegatedContext(text, start)) return false;
	return /(?:采用|使用|通过|借助|基于|指定|必须用|用|走|调用)\s*[\x60"'“‘]?\s*$/u.test(before);
}

/**
 * Report whether a lowercased binary token is an executable of any recipe.
 *
 * @param token - a token with path and .exe stripped.
 * @returns whether the recipe table knows it.
 */
export function isRecipeBinary(token) {
	return BINARY_OWNERS.has(token);
}

/**
 * Report whether one recipe declares a minimum version and the discovered
 * version is below it.
 *
 * @param version - discovered version string such as "3.13.3".
 * @param minVersion - minimum version such as "3.0".
 * @returns true when both parse and version < minVersion.
 */
export function belowMinVersion(version, minVersion) {
	if (typeof version !== "string" || typeof minVersion !== "string") return false;
	const parse = (value) => value.split(/[^0-9]+/u).filter((part) => part.length > 0).slice(0, 3).map(Number);
	const left = parse(version);
	const right = parse(minVersion);
	if (left.length === 0 || right.length === 0) return false;
	for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
		const a = left[index] ?? 0;
		const b = right[index] ?? 0;
		if (a < b) return true;
		if (a > b) return false;
	}
	return false;
}

/**
 * Verify the recipe table against the bundled skill catalog.
 *
 * @param skillNames - the catalog skill names.
 * @returns human-readable problems, empty when the table is complete and alias-free.
 */
export function recipeProblems(skillNames, tables = {}) {
	const recipes = tables.recipes ?? RECIPES;
	const libraries = tables.libraries ?? LIBRARIES;
	const capabilities = tables.capabilities ?? CAPABILITIES;
	const problems = [];
	const catalog = new Set(skillNames);
	for (const name of skillNames) {
		if (!Object.hasOwn(recipes, name)) problems.push('lib/recipes.js: "' + name + '" has no recipe');
	}
	for (const recipe of Object.values(recipes)) {
		if (!catalog.has(recipe.skill)) problems.push('lib/recipes.js: RECIPES names "' + recipe.skill + '", which is not a bundled skill');
		if (!Object.hasOwn(libraries, recipe.library)) problems.push('lib/recipes.js: "' + recipe.skill + '" names unknown library "' + recipe.library + '"');
		else if (!libraries[recipe.library].skills.includes(recipe.skill)) problems.push('lib/recipes.js: library "' + recipe.library + '" does not list skill "' + recipe.skill + '"');
		if (recipe.capabilities.length === 0) problems.push('lib/recipes.js: "' + recipe.skill + '" has no capability tag');
		for (const capability of recipe.capabilities) {
			if (!Object.hasOwn(capabilities, capability)) problems.push('lib/recipes.js: "' + recipe.skill + '" names unknown capability "' + capability + '"');
		}
		for (const key of Object.keys(recipe.usage)) {
			if (!recipe.capabilities.includes(key)) problems.push('lib/recipes.js: "' + recipe.skill + '" has usage for undeclared capability "' + key + '"');
		}
		if (typeof recipe.defaultUsage !== "string" || recipe.defaultUsage.length === 0) problems.push('lib/recipes.js: "' + recipe.skill + '" has no default usage');
		if (recipe.kind !== "meta" && recipe.binaries.length + recipe.pythonModules.length + recipe.nodeModules.length + recipe.images.length === 0) {
			problems.push('lib/recipes.js: "' + recipe.skill + '" declares no probe target');
		}
	}
	const seenAliases = new Map();
	for (const [library, def] of Object.entries(libraries)) {
		if (!def.skills.every((skill) => Object.hasOwn(recipes, skill) && recipes[skill].library === library)) {
			problems.push('lib/recipes.js: library "' + library + '" lists a skill that does not point back to it');
		}
		if (!def.aliases.includes(library)) problems.push('lib/recipes.js: library "' + library + '" does not own an alias matching its id');
		for (const alias of def.aliases) {
			const key = alias.toLowerCase();
			const owner = seenAliases.get(key);
			if (owner !== undefined && owner !== library) problems.push('lib/recipes.js: alias "' + alias + '" is shared by "' + owner + '" and "' + library + '"');
			seenAliases.set(key, library);
		}
	}
	return problems;
}
