import { StockCheckDto } from '../clinical/dto/after-rx.dto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../../core/users/schemas/user.schema';
import {
  PartnerCtx,
  PartnerPermGuard,
  RequirePerm,
} from '../rbac/partner-perm.guard';
import type { PartnerActor } from '../rbac/partner-perm.guard';
import { Perm } from '../rbac/partner-permissions';
import { StoreKind } from './schemas/stock-item.schema';
import { PartnerStockService } from './partner-stock.service';
import { PartnerPharmacyService } from './partner-pharmacy.service';
import { PartnerPharmacySalesService } from './partner-pharmacy-sales.service';
import { sendPdf } from './send-pdf';
import { PartnerAssetsService } from './partner-assets.service';
import { PartnerAssetTrackingService } from './partner-asset-tracking.service';
import {
  AdjustStockDto,
  AssetPingsDto,
  CreateAssetDto,
  CreateTrackingGatewayDto,
  UpdateTrackingGatewayDto,
  CreateStockItemDto,
  IssueStockDto,
  LogMaintenanceDto,
  UpdateAssetDto,
  DispenseDto,
  PharmacyQueueQueryDto,
  ImportStockDto,
  ReceiveStockDto,
  RecallBatchDto,
  RegisterQueryDto,
  ReturnDispenseDto,
  ReorderStockDto,
  StockItemsQueryDto,
  StockMovesQueryDto,
  StockSearchQueryDto,
  UpdateStockItemDto,
  WalkInPharmacyDto,
} from './dto/stores.dto';

/** Hospital Pharmacy & Medication Management. */
@ApiTags('Partner - Pharmacy')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner/pharmacy')
export class PartnerPharmacyController {
  constructor(
    private readonly stock: PartnerStockService,
    private readonly pharmacy: PartnerPharmacyService,
    private readonly sales: PartnerPharmacySalesService,
  ) {}

  @Post('availability')
  @HttpCode(200)
  @RequirePerm(Perm.CLINICAL_WRITE)
  @ApiOperation({ summary: 'Stock of the medicines being prescribed' })
  availability(@PartnerCtx() a: PartnerActor, @Body() dto: StockCheckDto) {
    return this.pharmacy.availability(a, dto.items);
  }

  @Post('import')
  @RequirePerm(Perm.PHARMACY_STOCK)
  @ApiOperation({ summary: 'Receive a wholesaler’s delivery as rows' })
  importRows(@PartnerCtx() a: PartnerActor, @Body() dto: ImportStockDto) {
    return this.sales.import(a, dto);
  }

  @Post('items/:id/recall')
  @HttpCode(200)
  @RequirePerm(Perm.PHARMACY_STOCK)
  @ApiOperation({
    summary: 'Recall a batch and tell every patient who was given it',
  })
  recall(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: RecallBatchDto,
  ) {
    return this.sales.recall(a, id, dto);
  }

  @Post('dispenses/:id/return')
  @HttpCode(200)
  @RequirePerm(Perm.PHARMACY_DISPENSE)
  @ApiOperation({ summary: 'Take unopened medicines back and refund them' })
  giveBack(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ReturnDispenseDto,
  ) {
    return this.sales.giveBack(a, id, dto);
  }

  @Get('dispenses/:id/bill.pdf')
  @RequirePerm(Perm.PHARMACY_DISPENSE)
  async billPdf(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.sales.billPdf(a, id));
  }

  @Post('walk-in')
  @RequirePerm(Perm.PHARMACY_DISPENSE)
  @ApiOperation({ summary: 'Dispense and bill walk-in / OTC medicines directly from stock' })
  walkIn(@PartnerCtx() a: PartnerActor, @Body() dto: WalkInPharmacyDto) {
    return this.sales.walkInBill(a, dto);
  }

  @Get('register')
  @RequirePerm(Perm.PHARMACY_DISPENSE)
  @ApiOperation({ summary: 'Controlled drugs register (Schedule H1 and X)' })
  register(@PartnerCtx() a: PartnerActor, @Query() q: RegisterQueryDto) {
    return this.sales.register(a, q);
  }

  @Get('register.pdf')
  @RequirePerm(Perm.PHARMACY_DISPENSE)
  async registerPdf(
    @PartnerCtx() a: PartnerActor,
    @Query() q: RegisterQueryDto,
    @Res() res: Response,
  ) {
    sendPdf(res, await this.sales.registerPdf(a, q));
  }

  @Get('ledger.pdf')
  @RequirePerm(Perm.PHARMACY_STOCK)
  @ApiOperation({ summary: 'Pharmacy Stock & Expiry Ledger PDF' })
  async ledgerPdf(@PartnerCtx() a: PartnerActor, @Res() res: Response) {
    sendPdf(res, await this.stock.stockLedgerPdf(a, StoreKind.PHARMACY));
  }

  @Get('items')
  @RequirePerm(Perm.PHARMACY_STOCK)
  @ApiOperation({
    summary: 'Pharmacy stock: medicines with batches, expiry and reorder state',
  })
  items(@PartnerCtx() a: PartnerActor, @Query() q: StockItemsQueryDto) {
    return this.stock.list(a, StoreKind.PHARMACY, q);
  }

  @Post('items')
  @RequirePerm(Perm.PHARMACY_STOCK)
  createItem(@PartnerCtx() a: PartnerActor, @Body() dto: CreateStockItemDto) {
    return this.stock.create(a, StoreKind.PHARMACY, dto);
  }

  @Patch('items/:id')
  @RequirePerm(Perm.PHARMACY_STOCK)
  updateItem(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateStockItemDto,
  ) {
    return this.stock.update(a, StoreKind.PHARMACY, id, dto);
  }

  @Post('items/:id/receive')
  @RequirePerm(Perm.PHARMACY_STOCK)
  @ApiOperation({
    summary: 'Receive a delivery (batch, expiry, price) into stock',
  })
  receive(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ReceiveStockDto,
  ) {
    return this.stock.receive(a, StoreKind.PHARMACY, id, dto);
  }

  @Post('items/:id/adjust')
  @HttpCode(200)
  @RequirePerm(Perm.PHARMACY_STOCK)
  @ApiOperation({
    summary: 'Count correction, expiry/damage write-off or return to supplier',
  })
  adjust(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: AdjustStockDto,
  ) {
    return this.stock.adjust(a, StoreKind.PHARMACY, id, dto);
  }

  @Post('items/:id/reorder')
  @HttpCode(200)
  @RequirePerm(Perm.PHARMACY_STOCK)
  @ApiOperation({
    summary:
      "Ask the item's supplier for more over WhatsApp (or get a wa.me link to send it)",
  })
  reorder(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ReorderStockDto,
  ) {
    return this.stock.reorder(a, StoreKind.PHARMACY, id, dto);
  }

  @Get('moves')
  @RequirePerm(Perm.PHARMACY_STOCK)
  @ApiOperation({ summary: 'Stock ledger' })
  moves(@PartnerCtx() a: PartnerActor, @Query() q: StockMovesQueryDto) {
    return this.stock.moves(a, StoreKind.PHARMACY, q);
  }

  @Get('queue')
  @RequirePerm(Perm.PHARMACY_DISPENSE)
  @ApiOperation({
    summary:
      "Signed e-prescriptions from the hospital's clinicians, with dispensing status",
  })
  queue(@PartnerCtx() a: PartnerActor, @Query() q: PharmacyQueueQueryDto) {
    return this.pharmacy.queue(a, q);
  }

  @Get('queue/:id')
  @RequirePerm(Perm.PHARMACY_DISPENSE)
  prescription(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.pharmacy.get(a, id);
  }

  @Post('queue/:id/dispense')
  @RequirePerm(Perm.PHARMACY_DISPENSE)
  @ApiOperation({
    summary: 'Dispense prescription lines from stock (first-expiry-first-out)',
  })
  dispense(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: DispenseDto,
  ) {
    return this.pharmacy.dispense(a, id, dto);
  }

  @Get('search')
  @RequirePerm(Perm.PHARMACY_DISPENSE)
  @ApiOperation({ summary: 'Find a stocked medicine to supply' })
  search(@PartnerCtx() a: PartnerActor, @Query() q: StockSearchQueryDto) {
    return this.pharmacy.search(a, q.q);
  }
}

/** Hospital Inventory & Central Supply: consumables, implants and equipment upkeep. */
@ApiTags('Partner - Central Supply')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, PartnerPermGuard)
@Roles(UserRole.PARTNER)
@Controller('partner/supply')
export class PartnerSupplyController {
  constructor(
    private readonly stock: PartnerStockService,
    private readonly assets: PartnerAssetsService,
    private readonly tracking: PartnerAssetTrackingService,
  ) {}

  @Get('items')
  @RequirePerm(Perm.SUPPLY_VIEW)
  @ApiOperation({
    summary:
      'Consumables, surgical items and implants with batches and reorder state',
  })
  items(@PartnerCtx() a: PartnerActor, @Query() q: StockItemsQueryDto) {
    return this.stock.list(a, StoreKind.CENTRAL, q);
  }

  @Post('items')
  @RequirePerm(Perm.SUPPLY_MANAGE)
  createItem(@PartnerCtx() a: PartnerActor, @Body() dto: CreateStockItemDto) {
    return this.stock.create(a, StoreKind.CENTRAL, dto);
  }

  @Patch('items/:id')
  @RequirePerm(Perm.SUPPLY_MANAGE)
  updateItem(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateStockItemDto,
  ) {
    return this.stock.update(a, StoreKind.CENTRAL, id, dto);
  }

  @Post('items/:id/receive')
  @RequirePerm(Perm.SUPPLY_MANAGE)
  receive(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ReceiveStockDto,
  ) {
    return this.stock.receive(a, StoreKind.CENTRAL, id, dto);
  }

  @Post('items/:id/adjust')
  @HttpCode(200)
  @RequirePerm(Perm.SUPPLY_MANAGE)
  adjust(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: AdjustStockDto,
  ) {
    return this.stock.adjust(a, StoreKind.CENTRAL, id, dto);
  }

  @Post('items/:id/issue')
  @RequirePerm(Perm.SUPPLY_MANAGE)
  @ApiOperation({
    summary:
      'Issue to a department, ward, theatre or patient (implants need the patient)',
  })
  issue(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: IssueStockDto,
  ) {
    return this.stock.issue(a, StoreKind.CENTRAL, id, dto);
  }

  @Post('items/:id/reorder')
  @HttpCode(200)
  @RequirePerm(Perm.SUPPLY_MANAGE)
  reorder(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: ReorderStockDto,
  ) {
    return this.stock.reorder(a, StoreKind.CENTRAL, id, dto);
  }

  @Get('moves')
  @RequirePerm(Perm.SUPPLY_VIEW)
  moves(@PartnerCtx() a: PartnerActor, @Query() q: StockMovesQueryDto) {
    return this.stock.moves(a, StoreKind.CENTRAL, q);
  }

  @Get('assets')
  @RequirePerm(Perm.SUPPLY_VIEW)
  @ApiOperation({
    summary: 'Equipment register with maintenance and calibration due dates',
  })
  listAssets(@PartnerCtx() a: PartnerActor) {
    return this.assets.list(a);
  }

  @Get('assets/gateways')
  @RequirePerm(Perm.SUPPLY_VIEW)
  @ApiOperation({ summary: 'BLE / RFID readers and the rooms they cover' })
  listGateways(@PartnerCtx() a: PartnerActor) {
    return this.tracking.listGateways(a);
  }

  @Post('assets/gateways')
  @RequirePerm(Perm.SUPPLY_MANAGE)
  @ApiOperation({ summary: 'Add a reader; its key is returned once' })
  createGateway(
    @PartnerCtx() a: PartnerActor,
    @Body() dto: CreateTrackingGatewayDto,
  ) {
    return this.tracking.createGateway(a, dto);
  }

  @Patch('assets/gateways/:id')
  @RequirePerm(Perm.SUPPLY_MANAGE)
  updateGateway(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateTrackingGatewayDto,
  ) {
    return this.tracking.updateGateway(a, id, dto);
  }

  @Post('assets/gateways/:id/rotate-key')
  @HttpCode(200)
  @RequirePerm(Perm.SUPPLY_MANAGE)
  rotateGatewayKey(@PartnerCtx() a: PartnerActor, @Param('id') id: string) {
    return this.tracking.rotateKey(a, id);
  }

  @Post('assets')
  @RequirePerm(Perm.SUPPLY_MANAGE)
  createAsset(@PartnerCtx() a: PartnerActor, @Body() dto: CreateAssetDto) {
    return this.assets.create(a, dto);
  }

  @Patch('assets/:id')
  @RequirePerm(Perm.SUPPLY_MANAGE)
  updateAsset(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: UpdateAssetDto,
  ) {
    return this.assets.update(a, id, dto);
  }

  @Post('assets/:id/logs')
  @RequirePerm(Perm.SUPPLY_MANAGE)
  @ApiOperation({ summary: 'Log a service, calibration, breakdown or repair' })
  logMaintenance(
    @PartnerCtx() a: PartnerActor,
    @Param('id') id: string,
    @Body() dto: LogMaintenanceDto,
  ) {
    return this.assets.log(a, id, dto);
  }
}

/** Machine endpoint for BLE / RFID gateways (no user session; the gateway key identifies it). */
@ApiTags('Asset tracking')
@Controller('asset-tracking')
export class AssetTrackingIngestController {
  constructor(private readonly tracking: PartnerAssetTrackingService) {}

  @Post('pings')
  @HttpCode(200)
  @ApiHeader({ name: 'x-gateway-key', required: true })
  @ApiOperation({
    summary:
      'Tags a gateway heard (beacon MAC / RFID EPC, optional RSSI); moves each tagged machine to the gateway’s room',
  })
  pings(
    @Headers('x-gateway-key') key: string | undefined,
    @Body() dto: AssetPingsDto,
  ) {
    return this.tracking.ingest(key, dto);
  }
}
